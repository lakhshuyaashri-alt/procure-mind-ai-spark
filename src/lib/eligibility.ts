import type { ComparisonStatus } from "./tender-data";
import type { TenderRequirements } from "./analyzed-tender";

export type Profile = {
  companyName: string;
  companyType: string;
  yearsInBusiness: string;
  annualTurnover: string;
  relevantExperience: string;
  similarProjects: string;
  certifications: string;
  location: string;
  employees: string;
};

export type Row = {
  requirement: string;
  required: string;
  company: string;
  status: ComparisonStatus;
  assessed: boolean;
};

export type Evaluation = {
  rows: Row[];
  score: number | null;
  checkedCount: number;
  unassessed: string[];
  verdict: "ELIGIBLE" | "PARTIALLY ELIGIBLE" | "NOT ELIGIBLE" | "UNABLE TO ASSESS";
  insights: { ok: boolean; assessed: boolean; text: string }[];
  recommendation: string;
};

const UNKNOWN = ["", "not specified", "not specified in the document", "n/a", "na"];
const isUnknown = (v: string) => UNKNOWN.includes(v.trim().toLowerCase());

/** Money in lakhs; returns null when the text has no usable figure. */
function toLakhs(v: string): number | null {
  const t = v.toLowerCase().replace(/,/g, "");
  const m = t.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  if (/crore|crores|\bcr\b/.test(t)) return n * 100;
  if (/lakh|lac/.test(t)) return n;
  if (n >= 100000) return n / 100000; // plain rupee amount
  return n;
}

function firstNumber(v: string): number | null {
  const m = v.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

function numeric(required: string, actual: string): ComparisonStatus {
  if (isUnknown(required)) return "PARTIAL";
  const r = firstNumber(required);
  const a = firstNumber(actual);
  if (r === null || a === null) return "PARTIAL";
  if (a >= r) return "PASS";
  return a >= r * 0.7 ? "PARTIAL" : "FAIL";
}

function money(required: string, actual: string): ComparisonStatus {
  if (isUnknown(required)) return "PARTIAL";
  const r = toLakhs(required);
  const a = toLakhs(actual);
  if (r === null || a === null) return "PARTIAL";
  if (a >= r) return "PASS";
  return a >= r * 0.7 ? "PARTIAL" : "FAIL";
}

function cert(required: string, held: string): ComparisonStatus {
  if (isUnknown(required)) return "PARTIAL";
  const h = held.toLowerCase();
  const tokens = required.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const ignored = [
    "the", "valid", "certificate", "certification", "required", "quality", "management",
    "submission", "date", "time", "bid", "shall", "hold", "held", "available",
  ];
  const key = tokens.filter((t) => t.length > 2 && !ignored.includes(t));
  if (!key.length) return "PARTIAL";
  const hits = key.filter((t) => h.includes(t)).length;
  if (hits === key.length) return "PASS";
  return hits > 0 ? "PARTIAL" : "FAIL";
}

function assessable(kind: keyof TenderRequirements, required: string): boolean {
  if (isUnknown(required)) return false;
  if (kind === "turnover") return toLakhs(required) !== null;
  if (kind === "experience" || kind === "similarProjects") return firstNumber(required) !== null;
  const tokens = required.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return tokens.some((t) => t.length > 2 && !["required", "certificate", "certification"].includes(t));
}

const WEIGHT: Record<ComparisonStatus, number> = { PASS: 100, PARTIAL: 50, FAIL: 0 };

export function evaluate(profile: Profile, req: TenderRequirements): Evaluation {
  const rows: Row[] = [
    {
      requirement: "Annual Turnover",
      required: isUnknown(req.turnover) ? "Not specified" : req.turnover,
      company: profile.annualTurnover,
      status: money(req.turnover, profile.annualTurnover),
      assessed: assessable("turnover", req.turnover),
    },
    {
      requirement: "Experience",
      required: isUnknown(req.experience) ? "Not specified" : req.experience,
      company: `${profile.yearsInBusiness} Years`,
      status: numeric(req.experience, profile.yearsInBusiness),
      assessed: assessable("experience", req.experience),
    },
    {
      requirement: isUnknown(req.certification) ? "Certification" : req.certification,
      required: isUnknown(req.certification) ? "Not specified" : "Required",
      company: profile.certifications || "None",
      status: cert(req.certification, profile.certifications),
      assessed: assessable("certification", req.certification),
    },
    {
      requirement: "Similar Projects",
      required: isUnknown(req.similarProjects) ? "Not specified" : req.similarProjects,
      company: profile.similarProjects,
      status: numeric(req.similarProjects, profile.similarProjects),
      assessed: assessable("similarProjects", req.similarProjects),
    },
  ];

  const checkedRows = rows.filter((r) => r.assessed);
  const unassessed = rows.filter((r) => !r.assessed).map((r) => r.requirement);
  const score = checkedRows.length
    ? Math.round(checkedRows.reduce((s, r) => s + WEIGHT[r.status], 0) / checkedRows.length)
    : null;
  const verdict: Evaluation["verdict"] = !checkedRows.length
    ? "UNABLE TO ASSESS"
    : checkedRows.every((r) => r.status === "PASS")
      ? unassessed.length
        ? "PARTIALLY ELIGIBLE"
        : "ELIGIBLE"
      : (score ?? 0) >= 50
        ? "PARTIALLY ELIGIBLE"
        : "NOT ELIGIBLE";

  const label: Record<ComparisonStatus, string> = {
    PASS: "requirement satisfied",
    PARTIAL: "requirement needs clarification",
    FAIL: "requirement not satisfied",
  };
  const insights = rows.map((r) => ({
    ok: r.assessed && r.status === "PASS",
    assessed: r.assessed,
    text: r.assessed
      ? `${r.requirement} — ${label[r.status]}`
      : `${r.requirement} — not specified clearly enough to assess`,
  }));

  const gaps = checkedRows.filter((r) => r.status !== "PASS").map((r) => r.requirement);
  const recommendation = !checkedRows.length
    ? "No checkable turnover, experience, certification or similar-project criteria were extracted. Review the tender document and verify its requirements before relying on this result."
    : !gaps.length && unassessed.length
      ? `All ${checkedRows.length} assessed criteria are met. ${unassessed.join(", ")} could not be assessed because the extracted tender requirements were incomplete; verify them in the original document.`
      : !gaps.length
    ? "All mandatory criteria are met. You may proceed with bid preparation."
    : verdict === "PARTIALLY ELIGIBLE"
      ? `Address or clarify ${gaps.join(", ")}${unassessed.length ? `; also verify ${unassessed.join(", ")}` : ""} with the procuring department before submitting a bid.`
      : `Mandatory criteria are unmet (${gaps.join(", ")})${unassessed.length ? `, and ${unassessed.join(", ")} could not be assessed` : ""}. Consider a joint venture or a more suitable tender.`;

  return { rows, score, checkedCount: checkedRows.length, unassessed, verdict, insights, recommendation };
}
