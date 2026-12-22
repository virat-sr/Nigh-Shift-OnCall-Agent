import nodemailer from "nodemailer";
import { marked } from "marked";
import { env } from "node:process";
import { log } from "./logger.js";

/**
 * Morning-report delivery. Each channel is on only when its settings are in .env:
 *   Slack: SLACK_BOT_TOKEN (xoxb-…, needs chat:write) + SLACK_CHANNEL (#name or ID; invite the bot there),
 *          or SLACK_WEBHOOK_URL (an incoming webhook)
 *   Email: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM, MAIL_TO (comma-separated)
 */
export function channels(): string[] {
  const c: string[] = [];
  if ((env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL) || env.SLACK_WEBHOOK_URL) c.push("slack");
  if (env.SMTP_HOST && env.MAIL_TO) c.push("email");
  return c;
}

/** Slack mrkdwn from the report's markdown: headings bold, **x** → *x*, links <url|text>. */
function toSlack(md: string): string {
  return md
    .replace(/^#{1,6}\s+(.*)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "<$2|$1>")
    .replace(/^---$/gm, "");
}

async function sendSlack(title: string, report: string, prUrl?: string): Promise<void> {
  const body = toSlack(report);
  // Slack section blocks hold 3000 chars: send the top of the report and link to the rest.
  const chunks: string[] = [];
  for (let rest = body; rest.length && chunks.length < 3; ) {
    const cut = rest.length <= 2900 ? rest.length : Math.max(rest.lastIndexOf("\n", 2900), 1000);
    chunks.push(rest.slice(0, cut)); rest = rest.slice(cut);
  }
  const truncated = chunks.join("").length < body.length;
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: title.slice(0, 150) } },
    ...chunks.map(t => ({ type: "section", text: { type: "mrkdwn", text: t } })),
  ];
  if (prUrl || truncated) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn",
      text: [prUrl && `Review the fixes: <${prUrl}|draft PR>`, truncated && "Full report on the PR and in runs/"].filter(Boolean).join(" · ") }] });
  }
  if (env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL) {
    // Bot token: chat.postMessage into SLACK_CHANNEL (the bot must be a member of it)
    const res = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
      body: JSON.stringify({ channel: env.SLACK_CHANNEL, text: title, blocks, unfurl_links: false }),
    });
    const data = await res.json() as { ok: boolean; error?: string };
    if (!data.ok) {
      const hint = data.error === "not_in_channel" ? ` (run /invite @night_watcher in ${env.SLACK_CHANNEL})`
        : data.error === "channel_not_found" ? " (check SLACK_CHANNEL; private channels need the bot invited)" : "";
      throw new Error(`Slack: ${data.error}${hint}`);
    }
    return;
  }
  const res = await fetch(env.SLACK_WEBHOOK_URL!, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: title, blocks }),
  });
  if (!res.ok) throw new Error(`Slack ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function sendEmail(title: string, report: string, prUrl?: string): Promise<void> {
  const port = Number(env.SMTP_PORT ?? 587);
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST, port, secure: port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  const footer = prUrl ? `\n\n---\nReview the fixes: ${prUrl}` : "";
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:760px;line-height:1.5;color:#1f2328">
${await marked.parse(report + footer)}</div>`.replace(/<table>/g, '<table style="border-collapse:collapse" border="1" cellpadding="6">');
  await transport.sendMail({
    from: env.MAIL_FROM ?? env.SMTP_USER, to: env.MAIL_TO, subject: title,
    text: report + footer, html,
  });
}

/** Send the report to every configured channel. Failures are logged per channel and never thrown. */
export async function notifyReport(report: string, prUrl?: string): Promise<string[]> {
  const title = (/^#\s+(.+)$/m.exec(report)?.[1] ?? "NightShift morning report").replace(/\*\*/g, "");
  const sent: string[] = [];
  for (const ch of channels()) {
    try {
      if (ch === "slack") await sendSlack(title, report, prUrl);
      else await sendEmail(title, report, prUrl);
      sent.push(ch);
      log("INFO", `Morning report sent via ${ch}`);
    } catch (err) {
      log("WARN", `Could not send the report via ${ch}: ${String(err).slice(0, 200)}`);
    }
  }
  if (!channels().length) log("INFO", "No Slack or email settings in .env; report not sent anywhere else");
  return sent;
}
