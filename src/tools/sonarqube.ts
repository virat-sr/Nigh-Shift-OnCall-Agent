import { config } from "../config.js";
import { log } from "./logger.js";
import type { Issue } from "./state.js";

const headers = (): HeadersInit => ({
  Authorization: `Bearer ${config.sonarToken}`,
});

const api = (path: string) => `${config.sonarBaseUrl}/api${path}`;

/** Fetch open issues from SonarQube, sorted by severity */
export async function getSonarIssues(page = 1, pageSize = 100): Promise<Issue[]> {
  const url = api(
    `/issues/search?componentKeys=${config.sonarProject}` +
    `&statuses=OPEN,CONFIRMED&types=BUG,CODE_SMELL,VULNERABILITY` +
    `&ps=${pageSize}&p=${page}&s=SEVERITY&asc=false`
  );
  log("INFO", `SonarQube: fetching issues page ${page}`);

  const res = await fetch(url, { headers: headers() });
  if (!res.ok) {
    log("ERROR", `SonarQube API ${res.status}: ${await res.text()}`);
    return [];
  }
  const data = await res.json() as {
    issues: Array<{
      key: string;
      rule: string;
      component: string;
      line?: number;
      message: string;
      severity: string;
      type: string;
    }>;
  };

  const issues = data.issues.filter(i => {
    const file = i.component.replace(`${config.sonarProject}:`, "");
    return !config.excludePaths.test(file);
  });
  const excluded = data.issues.length - issues.length;
  if (excluded > 0) log("INFO", `SonarQube: excluded ${excluded} issues in protected paths`);

  return issues.map(i => ({
    id: `sonar-${i.key}`,
    source: "sonarqube" as const,
    rule: i.rule,
    file: i.component.replace(`${config.sonarProject}:`, ""),
    line: i.line,
    message: i.message,
    severity: i.severity,
    status: "pending" as const,
  }));
}

/** Get project quality metrics (bugs, smells, coverage, etc.) */
export async function getSonarMetrics(): Promise<Record<string, string | number>> {
  const metricKeys = "bugs,code_smells,vulnerabilities,coverage,sqale_rating,reliability_rating,security_rating,duplicated_lines_density";
  const url = api(`/measures/component?component=${config.sonarProject}&metricKeys=${metricKeys}`);

  const res = await fetch(url, { headers: headers() });
  if (!res.ok) {
    log("ERROR", `SonarQube metrics API ${res.status}`);
    return {};
  }
  const data = await res.json() as {
    component: {
      measures: Array<{ metric: string; value: string }>;
    };
  };

  const metrics: Record<string, string | number> = {};
  for (const m of data.component.measures) {
    metrics[m.metric] = Number.isNaN(Number(m.value)) ? m.value : Number(m.value);
  }
  return metrics;
}

/** Check if quality gate passes */
export async function checkQualityGate(): Promise<{ status: string; conditions: unknown[] }> {
  const url = api(`/qualitygates/project_status?projectKey=${config.sonarProject}`);
  const res = await fetch(url, { headers: headers() });
  if (!res.ok) {
    log("ERROR", `SonarQube quality gate API ${res.status}`);
    return { status: "ERROR", conditions: [] };
  }
  const data = await res.json() as { projectStatus: { status: string; conditions: unknown[] } };
  return data.projectStatus;
}
