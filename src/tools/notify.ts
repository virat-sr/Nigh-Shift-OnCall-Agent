import nodemailer from "nodemailer";
import { env } from "node:process";
import { log } from "./logger.js";
import type { RunState } from "./state.js";
import { buildReportData, fmtDuration, groupItems, type Group, type Item, type ReportData } from "./report-data.js";

/**
 * Morning-report delivery. Each channel is on only when its settings are in .env:
 *   Slack: SLACK_WEBHOOK_URL (an incoming webhook), or SLACK_BOT_TOKEN (xoxb-…, chat:write) + SLACK_CHANNEL
 *   Email: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM, MAIL_TO (comma-separated)
 * Both layouts are built from the run's data (state, git, run.log), not from the LLM's markdown;
 * the email also attaches the reporter agent's full write-up.
 */
export function channels(): string[] {
  const c: string[] = [];
  if ((env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL) || env.SLACK_WEBHOOK_URL) c.push("slack");
  if (env.SMTP_HOST && env.MAIL_TO) c.push("email");
  return c;
}

const SEV: Record<string, { emoji: string; label: string; color: string; bg: string }> = {
  BLOCKER:  { emoji: "🔴", label: "Blocker",  color: "#b42318", bg: "#fef3f2" },
  CRITICAL: { emoji: "🟠", label: "Critical", color: "#c4320a", bg: "#fff4ed" },
  MAJOR:    { emoji: "🟡", label: "Major",    color: "#a15c07", bg: "#fffaeb" },
  MINOR:    { emoji: "🔵", label: "Minor",    color: "#175cd3", bg: "#eff8ff" },
  INFO:     { emoji: "⚪", label: "Info",     color: "#475467", bg: "#f2f4f7" },
};
const sev = (s: string) => SEV[s] ?? SEV.INFO;
/** "apps/web/app/api/v3/lib/array-budget.ts:310" → "…/lib/array-budget.ts:310" */
const shortPath = (p: string) => { const parts = p.split("/"); return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : p; };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const headline = (d: ReportData) =>
  `${plural(d.counts.fixed, "issue")} fixed overnight · ${d.counts.skipped} need a look · ${d.counts.pending} left`;

/* ───────────────────────── Slack (Block Kit) ───────────────────────── */

const slackEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function slackGroups<T extends { severity: string }>(items: T[], render: (i: T) => string, budget: number): { blocks: unknown[]; shown: number } {
  const blocks: unknown[] = [];
  let shown = 0;
  for (const s of Object.keys(SEV)) {
    const group = items.filter(i => i.severity === s);
    if (!group.length || shown >= budget) continue;
    const take = group.slice(0, Math.max(1, budget - shown));
    shown += take.length;
    let text = `*${sev(s).emoji}  ${sev(s).label}*  ·  ${group.length}\n` + take.map(render).join("\n");
    if (take.length < group.length) text += `\n_…and ${group.length - take.length} more_`;
    blocks.push({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2990) } });
  }
  return { blocks, shown };
}

export function slackBlocks(d: ReportData): { text: string; blocks: unknown[] } {
  const c = d.counts;
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: "🌙  NightShift morning report", emoji: true } },
    { type: "context", elements: [{ type: "mrkdwn",
      text: `*${d.repo}*  ·  ${d.dateLabel}  ·  ran ${fmtDuration(d.activeMs)} unattended (${plural(d.sessions, "session")})` }] },
    { type: "section", text: { type: "mrkdwn",
      text: `*${plural(c.fixed, "issue")} fixed overnight.* ${c.skipped ? `${c.skipped} skipped for you to look at, ` : ""}${c.pending} still in the backlog.` } },
    { type: "section", fields: [
      { type: "mrkdwn", text: `*✅  Fixed*\n${c.fixed}` },
      { type: "mrkdwn", text: `*⚠️  Skipped*\n${c.skipped}` },
      { type: "mrkdwn", text: `*🎯  Success rate*\n${c.successRate}%  (${c.fixed} of ${c.attempted})` },
      { type: "mrkdwn", text: `*📋  Still to do*\n${c.pending}` },
      { type: "mrkdwn", text: `*⏱  Active time*\n${fmtDuration(d.activeMs)}` },
      { type: "mrkdwn", text: `*🧪  CI failures*\n${c.ciSeen ? `${c.ciFixed} of ${c.ciSeen} fixed` : "None seen"}` },
    ] },
  ];
  const buttons: unknown[] = [];
  if (d.prUrl) buttons.push({ type: "button", style: "primary", text: { type: "plain_text", text: "Review the draft PR", emoji: true }, url: d.prUrl });
  if (d.sonarUrl) buttons.push({ type: "button", text: { type: "plain_text", text: "Open SonarQube", emoji: true }, url: d.sonarUrl });
  if (buttons.length) blocks.push({ type: "actions", elements: buttons });

  if (d.fixed.length) {
    blocks.push({ type: "divider" }, { type: "section", text: { type: "mrkdwn", text: `*✅  What got fixed*  (${d.fixed.length})` } });
    const groups = groupItems(d.fixed);
    const g = slackGroups(groups, (gr: Group) => {
      const n = gr.items.length;
      const where = n === 1
        ? `\`${slackEsc(shortPath(gr.items[0].file))}\`${gr.items[0].sha ? `  ·  commit \`${gr.items[0].sha}\`` : ""}`
        : `${n} places: ${gr.items.slice(0, 3).map(i => `\`${slackEsc(shortPath(i.file))}\``).join(", ")}${n > 3 ? ` +${n - 3} more` : ""}`;
      return `•  ${slackEsc(gr.message)}${n > 1 ? `  *×${n}*` : ""}\n      \`${gr.rule}\`  ·  ${where}`;
    }, 12);
    blocks.push(...g.blocks);
    if (g.shown < groups.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn",
      text: `${groups.length - g.shown} more kinds of fixes${d.prUrl ? ` are in the <${d.prUrl}|draft PR>` : " are listed in the attached full report"}.` }] });
  }
  if (d.skipped.length) {
    blocks.push({ type: "divider" }, { type: "section", text: { type: "mrkdwn", text: `*⚠️  Needs your attention*  (${d.skipped.length})` } });
    const g = slackGroups(d.skipped, i =>
      `•  \`${i.rule}\` in \`${slackEsc(shortPath(i.file))}\`\n      _${slackEsc(i.reason ?? "")}_`, 8);
    blocks.push(...g.blocks);
  }
  if (d.metrics.length) {
    blocks.push({ type: "divider" }, { type: "section", text: { type: "mrkdwn", text: "*📊  SonarQube*  (start of run → now)" } },
      { type: "section", fields: d.metrics.slice(0, 10).map(m => ({ type: "mrkdwn",
        text: `*${m.label}*\n${m.before}  →  ${m.now}${m.better === true ? "  ✅" : m.better === false ? "  🔺" : ""}` })) });
    if (d.metrics.every(m => m.better === null)) blocks.push({ type: "context", elements: [{ type: "mrkdwn",
      text: "Numbers move once the fixes are merged and SonarQube re-scans." }] });
  }
  if (d.pendingBySeverity.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn",
    text: `*Backlog left:*  ${d.pendingBySeverity.map(p => `${sev(p.severity).emoji} ${p.count} ${sev(p.severity).label.toLowerCase()}`).join("   ")}` }] });
  blocks.push({ type: "divider" }, { type: "context", elements: [{ type: "mrkdwn",
    text: "🤖  NightShift On-Call  ·  Omega agents plan and review, Tirion writes every fix  ·  nothing is pushed to `main`" }] });
  return { text: `NightShift: ${headline(d)}`, blocks: blocks.slice(0, 50) };
}

async function sendSlack(d: ReportData): Promise<void> {
  const payload = slackBlocks(d);
  if (env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL) {
    const res = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
      body: JSON.stringify({ channel: env.SLACK_CHANNEL, ...payload, unfurl_links: false }),
    });
    const data = await res.json() as { ok: boolean; error?: string };
    if (!data.ok) {
      const hint = data.error === "not_in_channel" ? ` (run /invite @your-bot in ${env.SLACK_CHANNEL})`
        : data.error === "channel_not_found" ? " (check SLACK_CHANNEL; private channels need the bot invited)" : "";
      throw new Error(`Slack: ${data.error}${hint}`);
    }
    return;
  }
  const res = await fetch(env.SLACK_WEBHOOK_URL!, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Slack ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/* ───────────────────────── Email (table layout, inline CSS) ───────────────────────── */

const h = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

const badge = (s: string) =>
  `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.02em;color:${sev(s).color};background:${sev(s).bg};white-space:nowrap">${sev(s).label}</span>`;
const code = (s: string) =>
  `<code style="font-family:${MONO};font-size:12px;color:#344054;background:#f2f4f7;border-radius:4px;padding:1px 5px;white-space:nowrap">${h(s)}</code>`;
const button = (href: string, label: string, primary: boolean) =>
  `<a href="${h(href)}" style="display:inline-block;padding:11px 20px;border-radius:8px;font-weight:600;font-size:14px;text-decoration:none;${primary
    ? "background:#4f46e5;color:#ffffff" : "background:#ffffff;color:#344054;border:1px solid #d0d5dd"}">${label}</a>`;

function tile(label: string, value: string, sub: string, color: string): string {
  return `<td width="33%" style="padding:6px" valign="top">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eaecf0;border-radius:10px;background:#ffffff">
    <tr><td style="padding:14px 16px">
      <div style="font-size:12px;font-weight:600;color:#667085;text-transform:uppercase;letter-spacing:.05em">${label}</div>
      <div style="font-size:28px;font-weight:700;color:${color};line-height:1.25;margin-top:4px">${value}</div>
      <div style="font-size:12px;color:#667085;margin-top:2px">${sub}</div>
    </td></tr>
  </table></td>`;
}

function section(title: string, count: number | null, inner: string): string {
  return `<tr><td style="padding:28px 32px 0">
  <div style="font-size:17px;font-weight:700;color:#101828">${title}${count !== null ? ` <span style="color:#667085;font-weight:500">(${count})</span>` : ""}</div>
  <div style="margin-top:12px">${inner}</div>
</td></tr>`;
}

function itemsTable(items: Item[], kind: "fixed" | "skipped"): string {
  const rows = items.map((i, n) => `<tr style="background:${n % 2 ? "#fcfcfd" : "#ffffff"}">
    <td style="padding:12px 12px;border-top:1px solid #eaecf0;vertical-align:top;width:76px">${badge(i.severity)}</td>
    <td style="padding:12px 12px;border-top:1px solid #eaecf0;vertical-align:top">
      <div style="font-size:14px;color:#101828;line-height:1.45">${h(kind === "fixed" ? i.message : i.reason ?? "")}</div>
      <div style="margin-top:6px;font-size:12px;color:#667085;line-height:1.8">${code(i.rule)} ${i.file ? `&nbsp;${code(shortPath(i.file))}` : ""}${
        kind === "fixed" && i.sha ? ` &nbsp;commit ${code(i.sha)}` : ""}${kind === "skipped" ? `<br>${h(i.message)}` : ""}</div>
    </td></tr>`).join("");
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eaecf0;border-radius:10px;border-collapse:separate;overflow:hidden">${rows}</table>`;
}

function fixedTable(groups: Group[]): string {
  const rows = groups.map((g, n) => {
    const count = g.items.length;
    const places = g.items.map(i =>
      `<tr><td style="padding:3px 0;font-size:12px;color:#667085">${code(shortPath(i.file))}${i.sha ? ` <span style="white-space:nowrap">· ${code(i.sha)}</span>` : ""}</td></tr>`).join("");
    return `<tr style="background:${n % 2 ? "#fcfcfd" : "#ffffff"}">
    <td style="padding:12px;border-top:1px solid #eaecf0;vertical-align:top;width:76px">${badge(g.severity)}</td>
    <td style="padding:12px;border-top:1px solid #eaecf0;vertical-align:top">
      <div style="font-size:14px;color:#101828;line-height:1.45">${h(g.message)}${count > 1
        ? ` <span style="display:inline-block;padding:1px 8px;border-radius:999px;background:#ecfdf3;color:#067647;font-size:12px;font-weight:700">×${count}</span>` : ""}</div>
      <div style="margin-top:6px">${code(g.rule)}</div>
      <table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:4px">${places}</table>
    </td></tr>`;
  }).join("");
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eaecf0;border-radius:10px;border-collapse:separate;overflow:hidden">${rows}</table>`;
}

export function emailHtml(d: ReportData): string {
  const c = d.counts;
  const buttons = [d.prUrl && button(d.prUrl, "Review the draft PR →", true), d.sonarUrl && button(d.sonarUrl, "Open SonarQube", false)]
    .filter(Boolean).join("&nbsp;&nbsp;");
  const metricsRows = d.metrics.map(m => `<tr>
    <td style="padding:10px 14px;border-top:1px solid #eaecf0;font-size:14px;color:#344054">${m.label}</td>
    <td style="padding:10px 14px;border-top:1px solid #eaecf0;font-size:14px;color:#667085;text-align:right">${h(m.before)}</td>
    <td style="padding:10px 14px;border-top:1px solid #eaecf0;font-size:14px;font-weight:600;text-align:right;color:${m.better === true ? "#067647" : m.better === false ? "#b42318" : "#101828"}">${h(m.now)}${m.better === true ? " ▼" : m.better === false ? " ▲" : ""}</td>
  </tr>`).join("");
  const totalPending = d.pendingBySeverity.reduce((a, p) => a + p.count, 0) || 1;
  const backlogBar = d.pendingBySeverity.map(p =>
    `<td width="${Math.max(4, Math.round((p.count / totalPending) * 100))}%" style="background:${sev(p.severity).color};height:10px;font-size:0;line-height:0">&nbsp;</td>`).join("");
  const backlogLegend = d.pendingBySeverity.map(p =>
    `<span style="white-space:nowrap;margin-right:14px"><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${sev(p.severity).color};vertical-align:middle"></span>&nbsp;${p.count} ${sev(p.severity).label.toLowerCase()}</span>`).join("");

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>NightShift morning report</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;font-family:${FONT};-webkit-font-smoothing:antialiased">
<div style="display:none;max-height:0;overflow:hidden">${h(headline(d))}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f4f7"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #eaecf0">

  <tr><td style="background:#101828;background-image:linear-gradient(135deg,#1e1b4b,#101828);padding:28px 32px">
    <div style="font-size:13px;color:#a5b4fc;font-weight:600;letter-spacing:.06em;text-transform:uppercase">🌙 NightShift On-Call</div>
    <div style="font-size:26px;color:#ffffff;font-weight:700;margin-top:6px;line-height:1.3">Good morning. Here's what happened overnight.</div>
    <div style="font-size:14px;color:#c7d2fe;margin-top:8px">${h(d.repo)} &nbsp;·&nbsp; ${h(d.dateLabel)} &nbsp;·&nbsp; ran ${fmtDuration(d.activeMs)} unattended</div>
  </td></tr>

  <tr><td style="padding:24px 26px 0">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr>${tile("Fixed", String(c.fixed), "committed by Tirion", "#067647")}${tile("Skipped", String(c.skipped), "need a human look", "#b54708")}${tile("Success rate", `${c.successRate}%`, `${c.fixed} of ${c.attempted} attempted`, "#4f46e5")}</tr>
      <tr>${tile("Still to do", String(c.pending), "in the backlog", "#344054")}${tile("Active time", fmtDuration(d.activeMs), plural(d.sessions, "session"), "#344054")}${tile("CI failures", c.ciSeen ? `${c.ciFixed}/${c.ciSeen}` : "0", c.ciSeen ? "fixed / seen" : "none seen", "#344054")}</tr>
    </table>
  </td></tr>

  ${buttons ? `<tr><td style="padding:20px 32px 0">${buttons}</td></tr>` : ""}

  ${d.fixed.length ? section("✅ What got fixed", d.fixed.length, fixedTable(groupItems(d.fixed))) : ""}
  ${d.skipped.length ? section("⚠️ Needs your attention", d.skipped.length,
    `<div style="font-size:13px;color:#667085;margin:-4px 0 10px">Tried but not committed: false positives, risky changes, or timeouts.</div>${itemsTable(d.skipped, "skipped")}`) : ""}
  ${d.metrics.length ? section("📊 SonarQube", null, `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eaecf0;border-radius:10px;border-collapse:separate">
      <tr><td style="padding:10px 14px;font-size:12px;font-weight:600;color:#667085;text-transform:uppercase;letter-spacing:.05em">Metric</td>
          <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#667085;text-transform:uppercase;letter-spacing:.05em;text-align:right">Start of run</td>
          <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#667085;text-transform:uppercase;letter-spacing:.05em;text-align:right">Now</td></tr>
      ${metricsRows}</table>
      ${d.metrics.every(m => m.better === null) ? `<div style="font-size:13px;color:#667085;margin-top:8px">These move once the fixes are merged and SonarQube re-scans the code.</div>` : ""}`) : ""}
  ${d.pendingBySeverity.length ? section("📋 Backlog left", c.pending, `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-radius:5px;overflow:hidden"><tr>${backlogBar}</tr></table>
      <div style="font-size:13px;color:#475467;margin-top:10px">${backlogLegend}</div>`) : ""}

  <tr><td style="padding:32px 32px 28px">
    <div style="border-top:1px solid #eaecf0;padding-top:18px;font-size:12px;color:#98a2b3;line-height:1.6">
      Sent by NightShift On-Call. Omega agents plan and review; Tirion writes every fix; nothing is pushed to <code style="font-family:${MONO}">main</code>.${
        d.branch ? ` Fixes are on <code style="font-family:${MONO}">${h(d.branch)}</code>.` : ""} The reporter agent's full write-up is attached.
    </div>
  </td></tr>
</table></td></tr></table></body></html>`;
}

export function emailText(d: ReportData): string {
  const c = d.counts;
  const lines = [
    "NightShift morning report", `${d.repo} · ${d.dateLabel} · ran ${fmtDuration(d.activeMs)} unattended`, "",
    `Fixed ${c.fixed} · Skipped ${c.skipped} · Success ${c.successRate}% · Still to do ${c.pending}`,
    d.prUrl ? `Review the draft PR: ${d.prUrl}` : "", "",
    `WHAT GOT FIXED (${d.fixed.length})`, ...d.fixed.map(i => `- [${sev(i.severity).label}] ${i.message} (${i.rule}, ${i.file}${i.sha ? `, ${i.sha}` : ""})`), "",
    `NEEDS YOUR ATTENTION (${d.skipped.length})`, ...d.skipped.map(i => `- [${sev(i.severity).label}] ${i.rule} in ${i.file}: ${i.reason}`), "",
    "SONARQUBE (start → now)", ...d.metrics.map(m => `- ${m.label}: ${m.before} → ${m.now}`),
  ];
  return lines.filter((l, n, a) => !(l === "" && a[n - 1] === "")).join("\n");
}

async function sendEmail(d: ReportData, fullReport: string): Promise<void> {
  const port = Number(env.SMTP_PORT ?? 587);
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST, port, secure: port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  await transport.sendMail({
    from: env.MAIL_FROM ?? env.SMTP_USER, to: env.MAIL_TO,
    subject: `🌙 NightShift: ${headline(d)}`,
    text: emailText(d), html: emailHtml(d),
    attachments: fullReport ? [{ filename: "morning-report.md", content: fullReport, contentType: "text/markdown" }] : [],
  });
}

/** Send the report to every configured channel. Failures are logged per channel and never thrown. */
export async function notifyReport(state: RunState, fullReport: string, opts: { running?: boolean } = {}): Promise<string[]> {
  const sent: string[] = [];
  if (!channels().length) { log("INFO", "No Slack or email settings in .env; report not sent anywhere else"); return sent; }
  const data = await buildReportData(state, opts);
  for (const ch of channels()) {
    try {
      if (ch === "slack") await sendSlack(data);
      else await sendEmail(data, fullReport);
      sent.push(ch);
      log("INFO", `Morning report sent via ${ch}`);
    } catch (err) {
      log("WARN", `Could not send the report via ${ch}: ${String(err).slice(0, 200)}`);
    }
  }
  return sent;
}
