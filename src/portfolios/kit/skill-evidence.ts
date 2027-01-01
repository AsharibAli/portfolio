/**
 * Which projects show which skill: one shared, reviewed table instead of a
 * guess per portfolio.
 *
 *   const evidence = skillEvidence(profile);
 *   for (const { skill, group, projects, matchedBy } of evidence) {
 *     if (!projects.length) show(skill, SKILL_WITHOUT_EVIDENCE); // "listed as a skill"
 *     for (const project of projects) show(project.title, describeMatch(matchedBy[project.id]));
 *   }
 *
 * Honesty bar: a visitor who follows a skill to a project must find the link
 * justified by that project's own tags, kind or description. A skill with no
 * such project says "listed as a skill" and never borrows links. When a rule
 * is in doubt it is left out. Skills missing from the table (e.g. added to the
 * data later) simply get no projects until someone reviews them here.
 *
 * Pure module: no React, no DOM access.
 */
import { canonicalTag, type Profile, type Project, type ProjectKind, type SkillGroup } from "./profile";

/* ────────────────────────────────────────────────────────────────────────
 * Table
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * How a skill is evidenced. A project matches when ANY of the four rules does.
 * Tags are compared after `canonicalTag`, case-sensitively; write them in their
 * canonical spelling ("Next.js", not "Nextjs").
 */
export interface SkillEvidenceRule {
  /** Canonical project tags that show the skill directly. */
  readonly tags?: readonly string[];
  /** Project kinds that show the skill (e.g. every "Community" project for community management). */
  readonly kinds?: readonly ProjectKind[];
  /** Tag groups: the project must carry at least one tag from EVERY group (e.g. a frontend tag and a backend tag). */
  readonly allOf?: readonly (readonly string[])[];
  /**
   * Matched against the project's own description. It must find words that
   * state the skill verbatim (a stack list naming "FastAPI", "full-stack",
   * "AI-powered"), so the visitor reads the justification on the project
   * itself. Case-sensitive unless flagged `i`. Don't use `g`/`y`: they are
   * stripped before matching and reported by `auditSkillEvidence`.
   */
  readonly description?: RegExp;
}

/**
 * The reviewed skill → evidence table (deeply frozen), keyed by the exact skill
 * strings in `src/data/resume-data.json` (`profile.skills`). Skills absent from the table,
 * or present with an empty rule, are "listed as a skill". `auditSkillEvidence`
 * reports keys, tags and kinds that no longer exist in the data.
 *
 *   SKILL_EVIDENCE["fastAPI"] // { description: /\bFastAPI\b/ }
 */
export const SKILL_EVIDENCE: Readonly<Record<string, SkillEvidenceRule>> = freezeTable({
  "HTML/CSS/Javascript": { tags: ["HTML", "CSS", "JavaScript"] },
  TypeScript: { tags: ["TypeScript"] },
  "React/Next.js": { tags: ["React", "Next.js", "NextAuth.js"], description: /\bReact\b|\bNext\.?js\b/ },
  "Tailwind CSS": { tags: ["Tailwind CSS"] },
  PostgreSQL: {},
  MongoDB: { tags: ["MongoDB"] },
  "Node.js": { tags: ["Express", "Npm Package"] },
  Hono: { tags: ["Hono"] },
  "Express.js": { tags: ["Express"] },
  Python: { tags: ["Python"], description: /\bPython\b/ },
  fastAPI: { description: /\bFastAPI\b/ },
  SQLModel: {},
  Stripe: { tags: ["Stripe"] },
  // Learn Visually teaches Docker and Kubernetes as topics; that is teaching, not use.
  Docker: {},
  "Docker Compose": {},
  Kubernetes: {},
  // No project's tags or text name these yet; add a rule here once one does.
  Helm: {},
  Terraform: {},
  "Cloudflare Workers": { tags: ["Cloudflare Workers"] },
  Dapr: {},
  Kafka: {},
  "Event-Driven Architecture": { description: /\bevent-driven\b/i },
  "CI/CD Actions": {},
  Solidity: { tags: ["Solidity", "Hardhat", "Foundry"] },
  EVM: { tags: ["Solidity", "Hardhat", "Foundry", "Wagmi", "ERC-4337"] },
  "Smart Contracts": { tags: ["Solidity", "Hardhat", "Foundry"], description: /\bsmart contract/i },
  Hardhat: { tags: ["Hardhat"] },
  Foundry: { tags: ["Foundry"] },
  "ERC-4337 Account Abstraction": { tags: ["ERC-4337"], description: /\baccount abstraction\b/i },
  "OpenAI Agents SDK": { description: /\bOpenAI Agents SDK\b/ },
  LangChain: { tags: ["LangChain"] },
  LangGraph: { description: /\bLangGraph\b/ },
  CrewAI: { description: /\bCrewAI\b/ },
  // Taught at GIAIC (Q4); no project text names it yet.
  "MCP (Model Context Protocol)": {},
  // Mavick runs one agent per department; DyorAI's agents combine analyses; ChatDev says multi-agent.
  "Multi-Agent Systems": { description: /\bmulti-agent\b|\bone AI agent per\b|\bAI agents combine\b/ },
  RAG: {},
  "Vercel AI SDK": { tags: ["AI SDK"] },
  // Not "Quizzes": a quiz app tests knowledge but its text never says he taught.
  "Tech Teaching": { tags: ["Interactive Tutorials", "Live Coding", "Textbook"] },
  "API Development": { tags: ["Hono", "Express"], description: /\bFastAPI\b/ },
  "Frontend Development": { tags: ["Next.js", "React", "NextAuth.js", "HTML", "CSS", "Tailwind CSS"] },
  "Backend Development": {
    tags: ["Hono", "Express", "MongoDB", "Drizzle", "Cloudflare Workers"],
    description: /\bFastAPI\b/,
  },
  "Full Stack Development": {
    allOf: [
      ["Next.js", "React", "HTML"],
      ["Express", "Hono", "MongoDB", "Drizzle", "Cloudflare Workers", "AWS S3", "Stripe"],
    ],
    description: /\bfull-stack\b/i,
  },
  "Blockchain Development": {
    tags: [
      "Solidity",
      "Hardhat",
      "Foundry",
      "Wagmi",
      "ERC-4337",
      "NFTs",
      "Tokens",
      "Metaplex",
      "Solana Blinks",
      "Reserve Protocol",
      "Blockchain Explorer",
      "Open Campus ID",
    ],
  },
  "AI Development": {
    tags: ["AI Agents", "AI Agent", "Agentic AI", "OpenAI", "LangChain", "AI SDK", "ChatDev"],
    description: /\bAI-powered\b|\bAI assistant\b|\bOpenAI\b/,
  },
  "Prompt Engineering": { tags: ["Prompt Engineering"] },
  "Content Creator": {},
  "Content Writer": { tags: ["Textbook", "Terminology"], kinds: ["Translation"] },
  // Not kind "Community": that would link the GIAIC Quiz App, which is an app, not management.
  "Community Management": { tags: ["Challenge"], description: /\bOrganized\b|\bcompetition\b/ },
  "Project Management": {},
});

/** Freezes the table, its rules and their arrays (RegExps stay as they are). */
function freezeTable(table: Record<string, SkillEvidenceRule>): Readonly<Record<string, SkillEvidenceRule>> {
  for (const rule of Object.values(table)) {
    if (rule.tags) Object.freeze(rule.tags);
    if (rule.kinds) Object.freeze(rule.kinds);
    if (rule.allOf) for (const group of Object.freeze(rule.allOf)) Object.freeze(group);
    Object.freeze(rule);
  }
  return Object.freeze(table);
}

/** `pattern` without `g`/`y`, so matching never reads or writes `lastIndex`. */
function plainPattern(pattern: RegExp): RegExp {
  return pattern.global || pattern.sticky ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")) : pattern;
}

/** The wording for a skill with no evidencing project. Use it verbatim: `{SKILL_WITHOUT_EVIDENCE}`. */
export const SKILL_WITHOUT_EVIDENCE = "listed as a skill";

/* ────────────────────────────────────────────────────────────────────────
 * Matching
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Why one project evidences one skill (the first rule that matched, checked in
 * the order tag → kind → allOf → description).
 * - `tag`: the canonical tag that matched.
 * - `kind`: the project's kind.
 * - `allOf`: one matching canonical tag per group, in group order.
 * - `description`: the exact text the pattern found in the description.
 */
export type SkillMatch =
  | { readonly by: "tag"; readonly tag: string }
  | { readonly by: "kind"; readonly kind: ProjectKind }
  | { readonly by: "allOf"; readonly tags: readonly string[] }
  | { readonly by: "description"; readonly text: string };

/** One skill with the projects that show it. */
export interface SkillEvidence {
  /** The skill exactly as in `profile.skills`. */
  readonly skill: string;
  /** Its group from `profile.skillGroups` (every skill has one; unknown ones fall back to "other"). */
  readonly group: { readonly id: SkillGroup["id"]; readonly label: string };
  /** Evidencing projects in data order, each once (the same objects as in `profile.projects`). Empty → "listed as a skill". */
  readonly projects: readonly Project[];
  /** Why each project matched, keyed by `Project.id`; has exactly the ids in `projects`. */
  readonly matchedBy: Readonly<Record<string, SkillMatch>>;
}

/** The table's rule for `skill`, or undefined. Own keys only, so "constructor" is not a rule. */
function ruleFor(skill: string): SkillEvidenceRule | undefined {
  return Object.hasOwn(SKILL_EVIDENCE, skill) ? SKILL_EVIDENCE[skill] : undefined;
}

function matchProject(rule: SkillEvidenceRule, project: Project, tags: ReadonlySet<string>): SkillMatch | null {
  for (const tag of rule.tags ?? []) {
    const canonical = canonicalTag(tag);
    if (tags.has(canonical)) return { by: "tag", tag: canonical };
  }
  if (rule.kinds?.includes(project.kind)) return { by: "kind", kind: project.kind };
  if (rule.allOf && rule.allOf.length > 0) {
    const picked: string[] = [];
    for (const group of rule.allOf) {
      const hit = group.map(canonicalTag).find((tag) => tags.has(tag));
      if (hit === undefined) break;
      picked.push(hit);
    }
    if (picked.length === rule.allOf.length) return { by: "allOf", tags: picked };
  }
  if (rule.description) {
    const found = plainPattern(rule.description).exec(project.description);
    if (found && found[0]) return { by: "description", text: found[0] };
  }
  return null;
}

const cache = new WeakMap<Profile, readonly SkillEvidence[]>();

/**
 * Every skill in `profile.skills` order with the projects that evidence it
 * under `SKILL_EVIDENCE`. Guarantees: one entry per skill (duplicates in the
 * data stay duplicates); projects in data order, de-duplicated by id, and the
 * same objects as in `profile.projects`; skills without a rule, or with no
 * matching project, get `projects: []`. Deterministic, deeply frozen (except
 * the shared Project objects) and cached per profile object, so repeated calls
 * return the same array — safe to call in render.
 *
 *   const lines = skillEvidence(profile);
 *   lines.find((line) => line.skill === "fastAPI")?.projects.map((p) => p.title);
 */
export function skillEvidence(profile: Profile): readonly SkillEvidence[] {
  const cached = cache.get(profile);
  if (cached) return cached;

  const groupOf = new Map<string, SkillEvidence["group"]>();
  for (const group of profile.skillGroups) {
    for (const skill of group.skills) if (!groupOf.has(skill)) groupOf.set(skill, { id: group.id, label: group.label });
  }
  const tagSets = profile.projects.map((project) => new Set(project.tags.map(canonicalTag)));

  const result = profile.skills.map<SkillEvidence>((skill) => {
    const rule = ruleFor(skill);
    const projects: Project[] = [];
    const matches: Array<[string, SkillMatch]> = [];
    const seen = new Set<string>();
    if (rule) {
      profile.projects.forEach((project, index) => {
        if (seen.has(project.id)) return;
        const match = matchProject(rule, project, tagSets[index] ?? new Set<string>());
        if (!match) return;
        seen.add(project.id);
        projects.push(project);
        matches.push([project.id, Object.freeze(match)]);
      });
    }
    return Object.freeze({
      skill,
      group: Object.freeze(groupOf.get(skill) ?? { id: "other", label: "Other" }),
      projects: Object.freeze(projects),
      // fromEntries defines own properties, so no id can reach the prototype.
      matchedBy: Object.freeze(Object.fromEntries(matches)),
    });
  });

  // Frozen: the cached result is shared by every portfolio rendering this profile.
  Object.freeze(result);
  cache.set(profile, result);
  return result;
}

/**
 * A short, factual reason for a match, for captions and screen readers:
 * "tagged Next.js", "Community project", "tagged Next.js + Hono",
 * "description says “FastAPI”". Undefined in → empty string.
 *
 *   describeMatch(line.matchedBy[project.id]) // "tagged Solidity"
 */
export function describeMatch(match: SkillMatch | undefined): string {
  if (!match) return "";
  switch (match.by) {
    case "tag":
      return `tagged ${match.tag}`;
    case "kind":
      return `${match.kind} project`;
    case "allOf":
      return `tagged ${match.tags.join(" + ")}`;
    case "description":
      return `description says “${match.text}”`;
  }
}

/**
 * Checks `SKILL_EVIDENCE` against the current data and returns one message per
 * problem (empty when clean), so typos and stale entries surface in a test or
 * check script instead of silently matching nothing:
 * table keys that are not skills, tags not spelled canonically or carried by no
 * project, kinds no project has, empty `allOf` groups, description patterns
 * with `g`/`y` flags or matching no project, and rules that evidence nothing.
 *
 *   const problems = auditSkillEvidence(profile);
 *   if (problems.length) throw new Error(problems.join("\n"));
 */
export function auditSkillEvidence(profile: Profile): string[] {
  const problems: string[] = [];
  const skills = new Set(profile.skills);
  const tags = new Set(profile.projectTags.map(({ tag }) => tag));
  const kinds = new Set<ProjectKind>(profile.projectKinds.map(({ kind }) => kind));
  const evidence = new Map(skillEvidence(profile).map((line) => [line.skill, line]));

  for (const [skill, rule] of Object.entries(SKILL_EVIDENCE)) {
    if (!skills.has(skill)) problems.push(`"${skill}": not a skill in the data`);
    const named = [...(rule.tags ?? []), ...(rule.allOf ?? []).flat()];
    for (const tag of named) {
      if (canonicalTag(tag) !== tag) problems.push(`"${skill}": tag "${tag}" is not canonical (use "${canonicalTag(tag)}")`);
      else if (!tags.has(tag)) problems.push(`"${skill}": no project is tagged "${tag}"`);
    }
    for (const kind of rule.kinds ?? []) {
      if (!kinds.has(kind)) problems.push(`"${skill}": no project has kind "${kind}"`);
    }
    for (const [index, group] of (rule.allOf ?? []).entries()) {
      if (group.length === 0) problems.push(`"${skill}": allOf group ${index + 1} is empty`);
    }
    const pattern = rule.description;
    if (pattern) {
      if (/[gy]/.test(pattern.flags)) problems.push(`"${skill}": description pattern must not use g/y flags`);
      const plain = plainPattern(pattern);
      if (!profile.projects.some((project) => plain.test(project.description))) {
        problems.push(`"${skill}": description pattern ${String(pattern)} matches no project`);
      }
    }
    const hasRule = Boolean(rule.tags?.length || rule.kinds?.length || rule.allOf?.length || rule.description);
    if (hasRule && skills.has(skill) && evidence.get(skill)?.projects.length === 0) {
      problems.push(`"${skill}": has a rule but no project matches it`);
    }
  }
  return problems;
}
