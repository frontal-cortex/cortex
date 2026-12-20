import { matchLoop } from "../../lib/finish";
import { suppressed } from "../../lib/brief";
import { FinishStatus } from "./FinishStatus";
import { confirmAction } from "../../lib/confirmAction";
import { useContext, useEffect, useState } from "react";
import { OrganizerContext, type OrganizerModel } from "../../hooks/useOrganizer";
import {
  age,
  automatic,
  canPropose,
  eligible,
  fromFinding,
  prepare,
  query,
  rank,
  type Action,
  type Candidate,
  type Capture,
  type Finding,
  type Grant,
  type Mode,
  type Preview,
  type Rule,
} from "../../lib/organize";
import { day } from "../../lib/brief";
import {
  fieldNames,
  observe,
  prefill,
  rememberable,
  remember,
  resetLearning,
  unhide,
} from "../../lib/learning";
import { Learning } from "./Learning";
import styles from "./Organizer.module.css";

type Model = { m: OrganizerModel };
type Open = { open: (path: string) => void };
const options = ["note", "task", "promise", "waiting", "revisit", "idea", "question", "decision"];
const actionable = ["task", "waiting", "promise", "revisit"];
function Sources({
  m,
  value,
  onChange,
  kind,
  label,
}: { value?: string; onChange: (path: string) => void; kind?: string; label: string } & Model) {
  return (
    <label>
      {label}
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">None selected</option>
        {m.inbox?.sources
          .filter((s) => !kind || s.kind === kind)
          .map((s) => (
            <option key={s.path} value={s.path}>
              {s.title} · {s.path}
            </option>
          ))}
      </select>
    </label>
  );
}

function CaptureRow({ m, cap, open }: { cap: Capture } & Model & Open) {
  const [model, setModel] = useState<Candidate[]>([]);
  const [edits, setEdits] = useState<Record<string, Partial<Action>>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const provider = m.profile.provider ?? "codex";
  const account =
    provider === "claude"
      ? { name: "Claude Code", company: "Anthropic", plan: "Claude" }
      : provider === "codex"
        ? { name: "Codex", company: "OpenAI", plan: "ChatGPT" }
        : null;
  const [waiting, setWaiting] = useState(false);
  const items = [...model, ...cap.candidates.filter((i) => !model.some((c) => c.id === i.id))].filter((i) =>
    eligible(m.profile, i.id),
  );
  const base = (i: Candidate): Action => ({
    ...prepare(cap, i),
    folder: m.profile.defaultFolder ?? "notes/filed",
  });
  // Edits win over remembered defaults, which win over the original suggestion.
  const defaults = (i: Candidate) => {
    const b = base(i);
    return prefill(m.profile, i, b, edits[i.id]?.project ?? b.project ?? "", m.inbox?.sources ?? []);
  };
  const draft = (i: Candidate): Action => ({ ...base(i), ...defaults(i), ...edits[i.id] });
  const edit = (i: Candidate, patch: Partial<Action>) =>
    setEdits((prev) => ({ ...prev, [i.id]: { ...prev[i.id], ...patch } }));
  const name = (path: string) => m.inbox?.sources.find((s) => s.path === path)?.title ?? path;
  const selectedItems = items.filter((i) => selected.includes(i.id) && i.state === "open");
  const grant = canPropose(m.profile);
  const analyze = () =>
    m.perform(async () => {
      const consent =
        provider === "local" ||
        (await confirmAction(
          account
            ? `Send this passage once to ${account.company} through ${account.name}? This uses your signed-in ${account.plan} plan.`
            : "Send only this passage to OpenAI using " + m.profile.model + "? Provider charges may apply.",
        ));
      if (!consent) return;
      const seq = m.epoch.current;
      setWaiting(true);
      try {
        const result = await m.local<{ items: Candidate[]; warning: string | null }>({
          kind: "analyze",
          request: {
            path: cap.path,
            revision: cap.revision,
            anchor: cap.id,
            quote: cap.quote,
            remote: provider === "remote",
            codex: provider === "codex",
            claude: provider === "claude",
            model: account ? "" : m.profile.model,
            consent,
          },
        });
        if (seq !== m.epoch.current) return;
        setModel(result.items);
        setSelected([]);
        setEdits({});
        if (result.warning) m.setNotice(result.warning);
      } finally {
        setWaiting(false);
      }
    });
  async function submit() {
    const actions = selectedItems.map(draft);
    await m.propose(
      actions,
      () => setSelected([]),
      selectedItems.map((i, n) => observe(i, base(i), actions[n])),
    );
  }
  return (
    <article>
      <div className={styles.bar}>
        <button onClick={() => open(cap.path)}>
          {cap.date || "Undated"} · {cap.path}
        </button>
        <button onClick={() => m.hide(cap.id)}>File away</button>
      </div>
      <blockquote>{cap.quote}</blockquote>
      {m.profile.mode !== "observe" &&
        items.map((i) => {
          const a = draft(i);
          const filled = Object.entries(defaults(i)).filter(
            ([f, v]) =>
              a[f as keyof typeof fieldNames] === v &&
              edits[i.id]?.[f as keyof typeof fieldNames] === undefined,
          ) as [keyof typeof fieldNames, string][];
          return (
            <details key={i.id} open={selected.includes(i.id) || undefined}>
              <summary>
                {a.kind} · {a.title} {i.state !== "open" && " · " + i.state}
              </summary>
              <p>Evidence · {i.evidence}</p>
              {i.uncertainty && <p>{i.uncertainty}</p>}
              {i.existing.map((p) => (
                <button key={p} onClick={() => open(p)}>
                  Open match · {p}
                </button>
              ))}
              {i.state === "open" && (
                <>
                  <div className={styles.form}>
                    <label>
                      Type
                      <select value={a.kind} onChange={(e) => edit(i, { kind: e.target.value })}>
                        {options.map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Title
                      <input value={a.title} onChange={(e) => edit(i, { title: e.target.value })} />
                    </label>
                    {actionable.includes(a.kind) ? (
                      <label>
                        {a.kind === "waiting" ? "Follow up" : "Due"}
                        <input
                          type="date"
                          value={a.due ?? ""}
                          onChange={(e) => edit(i, { due: e.target.value || null })}
                        />
                      </label>
                    ) : (
                      <label>
                        File under
                        <input value={a.folder} onChange={(e) => edit(i, { folder: e.target.value })} />
                      </label>
                    )}
                    <Sources
                      m={m}
                      kind="person"
                      label="Person"
                      value={a.person}
                      onChange={(person) => edit(i, { person })}
                    />
                    <Sources
                      m={m}
                      kind="project"
                      label="Project"
                      value={a.project}
                      onChange={(project) => edit(i, { project })}
                    />
                    <label>
                      Tags
                      <input
                        value={(a.tags ?? []).join(",")}
                        onChange={(e) => edit(i, { tags: e.target.value.split(",") })}
                      />
                    </label>
                  </div>
                  {filled.map(([f, value]) => (
                    <p key={f} className={styles.bar}>
                      <span>
                        Your default for {name(a.project ?? "")} set {fieldNames[f]} to {name(value)}.
                      </span>
                      <button onClick={() => edit(i, { [f]: base(i)[f] ?? "" })}>Use original</button>
                    </p>
                  ))}
                  {rememberable(m.profile, i, base(i), a).map((r) => (
                    <p key={r.field} className={styles.bar}>
                      <span>
                        Next time in {name(r.project)},{" "}
                        {r.field === "folder"
                          ? "notes"
                          : r.from
                            ? `suggestions with ${fieldNames[r.field]} ${name(r.from)}`
                            : `suggestions without a ${fieldNames[r.field]}`}{" "}
                        start with {fieldNames[r.field]} {name(r.to)}. You can change this in Learning.
                      </span>
                      <button onClick={() => m.write((p) => remember(p, r.project, r.field, r.from, r.to))}>
                        Remember here
                      </button>
                    </p>
                  ))}
                  {i.mentions.map((path) => (
                    <label key={path}>
                      <input
                        type="checkbox"
                        checked={!!a.related?.[path]}
                        onChange={(e) => {
                          const related = { ...a.related };
                          const source = m.inbox?.sources.find((s) => s.path === path);
                          if (e.target.checked && source) related[path] = source.revision;
                          else delete related[path];
                          edit(i, { related });
                        }}
                      />{" "}
                      Link {path}
                    </label>
                  ))}
                  <div className={styles.bar}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.includes(i.id)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? [...selected, i.id] : selected.filter((id) => id !== i.id),
                          )
                        }
                      />{" "}
                      Include in proposal
                    </label>
                    <button onClick={() => m.dismiss(i.id, i.kind)}>Dismiss</button>
                  </div>
                </>
              )}
            </details>
          );
        })}
      {m.desktop && m.profile.mode !== "observe" && (
        <details>
          <summary>Optional model analysis</summary>
          <p>
            Cortex sends this passage and extraction instructions once.{" "}
            {account
              ? `${account.name} uses your ${account.plan} sign-in and plan limits.`
              : "Limit of 800 output tokens."}
          </p>
          <div className={styles.bar}>
            {waiting && (
              <span role="status">
                {account ? `Waiting for ${account.name} (up to 90 seconds)…` : "Waiting for model…"}
              </span>
            )}
            <select
              disabled={waiting}
              aria-label="Provider"
              value={provider}
              onChange={(e) => m.patch({ provider: e.target.value })}
            >
              <option value="local">Local · 127.0.0.1:11434</option>
              <option value="codex">Codex · ChatGPT sign-in</option>
              <option value="claude">Claude Code · Claude account</option>
              <option value="remote">Remote · api.openai.com</option>
            </select>
            {!account && (
              <input
                aria-label="Model"
                placeholder="Model name"
                value={m.profile.model}
                onChange={(e) => m.patch({ model: e.target.value })}
              />
            )}
            <button disabled={m.busy || (!account && !m.profile.model.trim())} onClick={analyze}>
              Send this passage once
            </button>
          </div>
        </details>
      )}
      {selectedItems.length > 0 && (
        <div className={styles.bar}>
          <span>
            {selectedItems.length} selected · Tasks go to {m.inbox?.destination}
          </span>
          <button className={styles.primary} onClick={submit} disabled={!grant || m.busy}>
            Preview proposal
          </button>
        </div>
      )}
    </article>
  );
}

function Captures({ m, open }: Model & Open) {
  const [filter, setFilter] = useState("");
  const [showFiled, setShowFiled] = useState(false);
  const page = m.inbox;
  if (!page) return <p>Reading captures…</p>;
  const rows = page.captures.filter(
    (c) => (showFiled || eligible(m.profile, c.id)) && c.quote.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <>
      <div className={styles.bar}>
        <input
          placeholder="Filter this batch"
          aria-label="Filter this batch"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <label>
          <input type="checkbox" checked={showFiled} onChange={(e) => setShowFiled(e.target.checked)} />{" "}
          Include filed
        </label>
        <button disabled={!m.offset} onClick={() => m.setOffset(Math.max(0, m.offset - 25))}>
          Newer
        </button>
        <span>
          {page.total ? m.offset + 1 : 0}–{Math.min(m.offset + 25, page.total)} of {page.total}
        </span>
        <button disabled={m.offset + 25 >= page.total} onClick={() => m.setOffset(m.offset + 25)}>
          Older
        </button>
      </div>
      {m.profile.mode === "suggest" && (
        <p>Edit suggestions here. Choose Propose under Preferences to create reviewable changes.</p>
      )}
      {!rows.length && <p>No captures here. Use Quick Capture to add a thought to your journal.</p>}
      {rows.map((cap) => (
        <CaptureRow key={cap.id + cap.revision} m={m} cap={cap} open={open} />
      ))}
    </>
  );
}

function Loops({ m, open }: Model & Open) {
  const [kind, setKind] = useState("");
  const [group, setGroup] = useState("project");
  const [search, setSearch] = useState("");
  const [loops, setLoops] = useState<Capture[]>();
  useEffect(() => {
    let cancelled = false;
    setLoops(undefined);
    m.read<Capture[]>({ kind: "loops" })
      .then((rows) => {
        if (!cancelled) setLoops(rows);
      })
      .catch((e) => {
        if (!cancelled) m.setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [m.read, m.version, m.inbox]);
  const rows = (loops ?? [])
    .filter((cap) => eligible(m.profile, cap.id))
    .flatMap((cap) =>
      cap.candidates
        .filter(
          (i) =>
            !i.projects.some((p) => m.profile.paused.includes(p)) &&
            i.state !== "resolved" &&
            eligible(m.profile, i.id) &&
            (kind ? i.kind === kind : !["note", "decision"].includes(i.kind)),
        )
        .map((i) => {
          const paths = group === "person" ? i.people : i.projects;
          const label =
            group === "age"
              ? (age(cap.date) ?? 0) + " days"
              : paths.map((path) => m.inbox?.sources.find((s) => s.path === path)?.title).join(", ") ||
                "Unassigned";
          const task = [...i.existing, cap.path].find((path) =>
            m.inbox?.sources.some((s) => s.path === path && s.kind === "task"),
          );
          const revision = m.inbox?.sources.find((s) => s.path === task)?.revision;
          const item = task ? matchLoop(m.work ?? [], task, i.title, revision) : undefined;
          return { i, cap, label, task, item };
        }),
    )
    .filter(({ item }) => !item || !suppressed(item, m.daily.prefs, day(new Date())))
    .filter((r) => (r.label + " " + r.i.title).toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) =>
      group === "age" ? parseInt(b.label) - parseInt(a.label) : a.label.localeCompare(b.label),
    );
  return (
    <>
      <div className={styles.bar}>
        <select aria-label="Commitment type" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All open loops</option>
          {options.slice(1).map((k) => (
            <option key={k} value={k}>
              {k === "promise" ? "What have I promised?" : k}
            </option>
          ))}
        </select>
        <select aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value)}>
          {["project", "person", "age"].map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <input
          placeholder="Filter by name or text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <FinishStatus m={m} />
      {rows.map(({ i, cap, label, task, item }, index) => (
        <div key={i.id}>
          {rows[index - 1]?.label !== label && <h4>{label}</h4>}
          <button onClick={() => open(i.existing[0] ?? cap.path)}>{i.title}</button> · {i.kind} · {i.state}
          <span className={styles.actions}>
            {task && (!m.daily?.brief || item?.actionable) && m.finish?.available && (
              <button
                disabled={m.busy || !!m.finish.busy}
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("cortex:complete", {
                      detail: {
                        path: task,
                        title: i.title,
                        revision: m.inbox?.sources.find((s) => s.path === task)?.revision,
                      },
                    }),
                  )
                }
              >
                Done
              </button>
            )}
            <button
              onClick={() => {
                if (!item) return m.snooze(i.id, task);
                m.daily.update((p) => ({ ...p, hidden: { ...p.hidden, [item.id]: day(new Date(), 1) } }));
                m.deferred(item.path, item.thread);
              }}
            >
              Tomorrow
            </button>
            <button
              title="Hide from your view. The task stays open."
              onClick={() =>
                item
                  ? m.daily.update((p) => ({ ...p, hidden: { ...p.hidden, [item.id]: "dismissed" } }))
                  : m.hide(i.id)
              }
            >
              Hide
            </button>
          </span>
        </div>
      ))}
      {!rows.length && <p>{loops ? "No matching open commitments." : "Reading commitments…"}</p>}
      <div className={styles.bar}>
        <button disabled={!m.offset} onClick={() => m.setOffset(m.offset - 25)}>
          Newer captures
        </button>
        <button disabled={m.offset + 25 >= (m.inbox?.total ?? 0)} onClick={() => m.setOffset(m.offset + 25)}>
          Older captures
        </button>
      </div>
    </>
  );
}

export function Evidence({ m, f: raw, open }: Model & Open & { f: Finding }) {
  const f = m.scoped(raw);
  const [search, setSearch] = useState(f.title);
  const [draft, setDraft] = useState("");
  const [title, setTitle] = useState(f.title);
  const [type, setType] = useState(fromFinding(f).kind);
  const target = Object.keys(f.related)[0];
  const submit = async () => {
    const a = fromFinding(f);
    await m.propose([{ ...a, title, kind: type, folder: "notes", body: draft || a.body }], undefined, [
      { item: f.id, kind: f.kind, project: f.project ?? "", fields: {} },
    ]);
  };
  const research = () =>
    m.perform(async () => {
      const consent = await confirmAction("Send this query to English Wikipedia?\n\n" + search);
      if (!consent) return;
      const result = await m.local<{ title: string; url: string; excerpt: string }[]>({
        kind: "research",
        request: {
          path: f.source,
          revision: f.revision,
          question: f.evidence,
          query: search,
          consent,
        },
      });
      setDraft(
        "Retrieved " +
          day(new Date()) +
          " from Wikipedia. Verify the sources before relying on this draft.\n\n" +
          result
            .map(
              (r) =>
                "### " +
                r.title.replace(/[\r\n]/g, " ") +
                "\n\n" +
                r.url +
                "\n\n> " +
                r.excerpt.replace(/[\r\n]+/g, " "),
            )
            .join("\n\n"),
      );
      setType("research");
    });
  return (
    <article>
      <div className={styles.bar}>
        <strong>{f.title}</strong>
        <span>{f.kind}</span>
      </div>
      <p>{f.reason}</p>
      <button onClick={() => open(f.source)}>{f.source}</button>
      {f.evidence && <blockquote>{f.evidence}</blockquote>}
      {target && (
        <>
          <button onClick={() => open(target)}>{target}</button>
          <blockquote>{f.other}</blockquote>
        </>
      )}
      {Object.keys(f.related)
        .slice(1)
        .map((path) => (
          <button key={path} onClick={() => open(path)}>
            {path}
          </button>
        ))}
      {f.kind === "Research" && m.desktop && (
        <details>
          <summary>Research this question</summary>
          <p>Only this query goes to English Wikipedia. Check it before sending.</p>
          <input value={search} aria-label="Outgoing query" onChange={(e) => setSearch(e.target.value)} />
          <button onClick={research} disabled={m.busy}>
            Send query once
          </button>
          {draft && <textarea rows={7} value={draft} onChange={(e) => setDraft(e.target.value)} />}
        </details>
      )}
      <div className={styles.bar}>
        {canPropose(m.profile) &&
          (target || ["Topic", "Project", "Template", "Person", "Archive"].includes(f.kind) || draft) && (
            <>
              <input aria-label="Proposal title" value={title} onChange={(e) => setTitle(e.target.value)} />
              {f.kind === "Near duplicate" && (
                <select value={type} onChange={(e) => setType(e.target.value)}>
                  <option value="consolidate">Consolidate into second note</option>
                  <option value="archive">Archive first</option>
                  <option value="rename">Rename first</option>
                </select>
              )}
              <button disabled={m.busy} onClick={submit}>
                Propose {type}
              </button>
            </>
          )}
        <button onClick={() => m.snooze(f.id)}>Tomorrow</button>
        <button title="Hide until this evidence changes" onClick={() => m.dismiss(f.id, f.kind)}>
          Dismiss
        </button>
        {f.project && (
          <button
            title={`Also rank ${f.kind} suggestions lower in this project. Fades over about a month.`}
            onClick={() => m.lessLikeThis(f)}
          >
            Less like this
          </button>
        )}
        <small>
          Rank {rank(f, m.profile)} · {rank(f, m.profile) - f.score} from your focus and choices
        </small>
      </div>
    </article>
  );
}

function Discover({ m, open }: Model & Open) {
  const [text, setText] = useState("");
  const [hits, setHits] = useState<Finding[]>();
  useEffect(() => {
    setHits(undefined);
  }, [m.version, m.profile.vectors, m.profile.neural]);
  return (
    <>
      <form
        className={styles.bar}
        onSubmit={(e) => {
          e.preventDefault();
          void m.perform(async () => {
            const seq = m.epoch.current;
            const result = await m.read<Finding[]>({ kind: "related", query: { ...query(m.profile), text } });
            if (seq === m.epoch.current) setHits(result);
          });
        }}
      >
        <input placeholder="Search related concepts" value={text} onChange={(e) => setText(e.target.value)} />
        <button disabled={!text.trim() || m.busy}>Find connections</button>
        {hits && (
          <button type="button" onClick={() => setHits(undefined)}>
            Clear
          </button>
        )}
      </form>
      {hits?.map((f) => (
        <Evidence key={f.id} m={m} f={f} open={open} />
      ))}
      {hits?.length === 0 && <p>No matches in the current scope.</p>}
      {m.report && (
        <>
          <h4>This week</h4>
          <p>{m.report.weekly}</p>
          <h4>This month</h4>
          <p>{m.report.monthly}</p>
        </>
      )}
      <h4>Connections and maintenance · {m.findings.length}</h4>
      {m.findings.slice(0, 40).map((f) => (
        <Evidence key={f.id} m={m} f={f} open={open} />
      ))}
    </>
  );
}

function Automation({ m }: Model) {
  const [grant, setGrant] = useState<Grant | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const fresh: Rule = { kind: "tag", folder: "notes/work", from: "", to: "", limit: 3 };
  const [rules, setRules] = useState<Rule[]>([fresh]);
  useEffect(() => {
    let active = true;
    m.local<Grant | null>({ kind: "grants" })
      .then((g) => {
        if (active) {
          setGrant(g);
          if (g) setRules(g.rules);
        }
      })
      .catch((e) => m.setError(String(e)));
    return () => {
      active = false;
    };
  }, [m.local]);
  function change(next: Rule[]) {
    setRules(next);
    setPreview(undefined);
  }
  return (
    <>
      <p>
        Rules run on this desktop from Home, on demand, or through an explicitly scheduled owner command. A
        run changes up to ten clean, committed notes in approved folders. Check History to undo changes.
      </p>
      {grant && (
        <div className={styles.bar}>
          <strong>
            {automatic(m.profile) ? "Active" : "Approved on desktop"} · {grant.rules.length} approved rules
          </strong>
          <button
            disabled={m.busy}
            onClick={async () => {
              if (await m.setMode("propose")) {
                setGrant(null);
                setPreview(undefined);
              }
            }}
          >
            Pause and clear approval
          </button>
          <button disabled={m.busy || !automatic(m.profile)} onClick={() => m.perform(m.run)}>
            Run approved rules
          </button>
          <button
            onClick={() =>
              m.perform(async () => {
                await m.local({ kind: "revoke" });
                m.patch({ mode: "off", neural: false });
                setGrant(null);
                setPreview(undefined);
              })
            }
          >
            Revoke
          </button>
        </div>
      )}
      {rules.map((r, i) => {
        const edit = (patch: Partial<Rule>) =>
          change(rules.map((v, k) => (i === k ? { ...v, ...patch } : v)));
        return (
          <article key={i}>
            <div className={styles.form}>
              <label>
                Action
                <select
                  value={r.kind}
                  onChange={(e) => edit({ kind: e.target.value as Rule["kind"], from: "", to: "" })}
                >
                  <option value="tag">Replace a frontmatter tag</option>
                  <option value="link">Link a unique mention</option>
                </select>
              </label>
              <label>
                Folder
                <input value={r.folder} onChange={(e) => edit({ folder: e.target.value })} />
              </label>
              {r.kind === "tag" ? (
                <>
                  <label>
                    From
                    <input value={r.from} onChange={(e) => edit({ from: e.target.value })} />
                  </label>
                  <label>
                    To
                    <input value={r.to} onChange={(e) => edit({ to: e.target.value })} />
                  </label>
                </>
              ) : (
                <Sources
                  m={m}
                  label="Note to link"
                  value={r.to}
                  onChange={(to) =>
                    edit({ to, from: m.inbox?.sources.find((s) => s.path === to)?.title ?? "" })
                  }
                />
              )}
              <label>
                Maximum notes
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={r.limit}
                  onChange={(e) => edit({ limit: Math.min(10, Math.max(1, Number(e.target.value))) })}
                />
              </label>
              {rules.length > 1 && (
                <button onClick={() => change(rules.filter((_, k) => k !== i))}>Remove</button>
              )}
            </div>
          </article>
        );
      })}
      <div className={styles.bar}>
        <button disabled={rules.length >= 5} onClick={() => change([...rules, fresh])}>
          Add a step
        </button>
        <button
          disabled={m.busy}
          onClick={() =>
            m.perform(async () => setPreview(await m.local<Preview>({ kind: "preview", rules })))
          }
        >
          Dry run
        </button>
      </div>
      {preview && (
        <>
          {preview.samples.map(([path, from, to], i) => (
            <p key={i}>
              {path} · {from} → {to}
            </p>
          ))}
          {!preview.samples.length && <p>No current matches. Approval also covers future matches.</p>}
          <button
            className={styles.primary}
            disabled={m.busy}
            onClick={() =>
              m.perform(async () => {
                const mode = rules.length === 1 ? "automatic" : "autonomous";
                const g = await m.local<Grant>({
                  kind: "approve",
                  mode,
                  rules,
                  fingerprint: preview.fingerprint,
                });
                setGrant(g);
                setPreview(undefined);
                m.patch({ mode });
              })
            }
          >
            Approve {rules.length === 1 ? "automatic rule" : "autonomous sequence"}
          </button>
        </>
      )}
    </>
  );
}

function Preferences({ m }: Model) {
  const [source, setSource] = useState("");
  const [draft, setDraft] = useState("");
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("notes");
  const p = m.profile;
  const note = m.inbox?.sources.find((s) => s.path === source);
  const contexts = ["Identity", "Goals", "Preferences", "Current focus", "Principles"];
  return (
    <>
      <div className={styles.form}>
        <label>
          Mode
          <select value={p.mode} disabled={m.busy} onChange={(e) => m.setMode(e.target.value as Mode)}>
            <option value="observe">Observe</option>
            <option value="suggest">Suggest</option>
            {m.desktop && <option value="propose">Propose</option>}
            {automatic(p) && <option value={p.mode}>Approved {p.mode} rules</option>}
            <option value="off">Off</option>
          </select>
        </label>
        <label>
          Check in after (days)
          <input
            type="number"
            min={1}
            max={365}
            value={p.interval}
            onChange={(e) => m.patch({ interval: Math.min(365, Math.max(1, Math.trunc(+e.target.value))) })}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={p.vectors}
            onChange={(e) => m.patch({ vectors: e.target.checked })}
          />{" "}
          Local concept vectors
        </label>
        {m.desktop && (
          <label>
            <input
              type="checkbox"
              checked={!!p.neural}
              onChange={async (e) => {
                const neural = e.target.checked;
                if (
                  !neural ||
                  (await confirmAction(
                    "Send included titles, passages and queries to the local embedding model on 127.0.0.1:11435 for searches and connections?",
                  ))
                ) {
                  void m.perform(async () => {
                    await m.local({ kind: "neural_permission", enabled: neural });
                    m.patch({ neural });
                  });
                }
              }}
            />{" "}
            Neural search on this desktop
          </label>
        )}
      </div>
      <p>
        Observe reads your vault. Suggest adds editable suggestions. Propose lets you create Git diffs for
        review. Automatic actions require a separate dry run and approval.
      </p>
      <h4>Personal context</h4>
      <div className={styles.form}>
        {contexts.map((label) => (
          <Sources
            m={m}
            key={label}
            label={label}
            value={p.context[label]}
            onChange={(path) => m.patch({ context: { ...p.context, [label]: path } })}
          />
        ))}
      </div>
      {canPropose(p) && (
        <div className={styles.bar}>
          <button
            onClick={() =>
              m.propose(
                contexts
                  .filter((label) => !p.context[label] && !m.inbox?.sources.some((s) => s.title === label))
                  .map((label) => ({
                    kind: "starter",
                    title: label,
                    body: "## " + label + "\n\n- \n\n## Last reviewed\n\n" + day(new Date()),
                  })),
              )
            }
          >
            Propose missing starter notes
          </button>
        </div>
      )}
      <h4>Pause projects</h4>
      {m.inbox?.sources
        .filter((s) => s.kind === "project" || s.kind === "goal")
        .map((s) => (
          <label key={s.path}>
            <input
              type="checkbox"
              checked={p.paused.includes(s.path)}
              onChange={(e) =>
                m.patch({
                  paused: e.target.checked
                    ? [...p.paused, s.path]
                    : p.paused.filter((path) => path !== s.path),
                })
              }
            />{" "}
            {s.title}
          </label>
        ))}
      {canPropose(p) && (
        <>
          <h4>Review a note change</h4>
          <Sources
            m={m}
            label="Source"
            value={source}
            onChange={(path) => {
              setSource(path);
              setTitle(m.inbox?.sources.find((s) => s.path === path)?.title ?? "");
              setFolder(path.slice(0, path.lastIndexOf("/")));
            }}
          />
          {note && (
            <>
              <textarea
                placeholder="Proposed addition to this note"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                disabled={!draft.trim()}
                onClick={() =>
                  m.propose([
                    { source, revision: note.revision, title: note.title, kind: "context", body: draft },
                  ])
                }
              >
                Propose addition
              </button>
              {source.startsWith("notes/") && (
                <div className={styles.bar}>
                  <input
                    aria-label="Destination folder"
                    value={folder}
                    onChange={(e) => setFolder(e.target.value)}
                  />
                  <input aria-label="New title" value={title} onChange={(e) => setTitle(e.target.value)} />
                  {["rename", "archive"].map((kind) => (
                    <button
                      key={kind}
                      onClick={() => m.propose([{ source, revision: note.revision, title, kind, folder }])}
                    >
                      Preview {kind}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
      {Object.keys(p.feedback).length > 0 && (
        <>
          <h4>Older ranking counts</h4>
          <p>These historical counts no longer affect ranking.</p>
        </>
      )}
      <p>
        Personal choices sync across signed-in devices on this host. Provider and rule permissions stay on
        this desktop.
      </p>
      {Object.entries(p.feedback).map(([k, v]) => (
        <div key={k} className={styles.bar}>
          <span>
            {k} · {v.accepted} accepted · {v.edited} edited · {v.dismissed} dismissed
          </span>
          <button
            onClick={() => {
              const next = { ...p.feedback };
              delete next[k];
              m.patch({ feedback: next });
            }}
          >
            Forget
          </button>
        </div>
      ))}
      <label>
        Suggested filing folder
        <input
          value={p.defaultFolder ?? "notes/filed"}
          onChange={(e) => m.patch({ defaultFolder: e.target.value })}
        />
      </label>
      <button
        onClick={() => {
          const link = document.createElement("a");
          link.href = URL.createObjectURL(
            new Blob([JSON.stringify({ ...p, decisions: undefined }, null, 2)], { type: "application/json" }),
          );
          link.download = "organizer-preferences.json";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }}
      >
        Export preferences
      </button>
      <button onClick={() => m.write(unhide)}>Restore all hidden items</button>
      <button
        onClick={async () => {
          if (
            await confirmAction(
              "Clear learned defaults and past feedback? Authored trials, review dates and decisions will stay.",
            )
          )
            m.write(resetLearning);
        }}
      >
        Reset learning
      </button>
      <button
        onClick={async () => {
          if (await confirmAction("Reset this profile’s organizer preferences and pause automatic work?"))
            void m.setMode("off", true);
        }}
      >
        Reset organizer
      </button>
    </>
  );
}

export function Organizer({ open }: Open) {
  const m = useContext(OrganizerContext)!;
  const tabs = [
    "Inbox",
    ...(m.profile.mode === "observe" ? [] : ["Open loops", "Discover", "Learning"]),
    "Preferences",
    ...(m.desktop ? ["Rules"] : []),
    "History",
  ];
  if (!m.enabled)
    return (
      <section className={styles.panel}>
        <div className={styles.bar}>
          <div>
            <h3>Organize your notes</h3>
            <p>Review captures and find connections on this vault. Start with local suggestions.</p>
          </div>
          <button
            className={styles.primary}
            onClick={() => {
              void m.setMode("suggest");
              m.setExpanded(true);
              m.setTab("Inbox");
            }}
          >
            Enable organizer
          </button>
        </div>
        {m.error && <p role="alert">{m.error}</p>}
      </section>
    );
  return (
    <section className={styles.panel} id="organizer">
      <div className={styles.bar}>
        <h3>Organizer</h3>
        <span>
          {m.profile.mode} · {m.inbox?.total ?? 0} captures
        </span>
        <button aria-expanded={m.expanded} onClick={() => m.setExpanded(!m.expanded)}>
          {m.expanded ? "Collapse" : "Open organizer"}
        </button>
      </div>
      {m.error && (
        <p role="alert">
          {m.error}{" "}
          <button
            onClick={() => {
              m.setError("");
              m.reload();
            }}
          >
            Retry
          </button>
        </p>
      )}
      {m.notice && <p role="status">{m.notice}</p>}
      {!!m.inbox?.skipped && <p>Skipped {m.inbox.skipped} unreadable sources.</p>}
      {m.expanded && m.digest && <p>{m.digest}</p>}
      {m.expanded && (
        <>
          <div className={styles.bar}>
            {tabs.map((tab) => (
              <button key={tab} aria-pressed={tab === m.tab} onClick={() => m.setTab(tab)}>
                {tab}
              </button>
            ))}
            <button onClick={m.reload}>Refresh</button>
          </div>
          {m.busy && <p role="status">Working…</p>}
          {m.tab === "Inbox" && <Captures m={m} open={open} />}
          {m.profile.mode !== "observe" && m.tab === "Open loops" && <Loops m={m} open={open} />}
          {m.profile.mode !== "observe" && m.tab === "Discover" && <Discover m={m} open={open} />}
          {m.profile.mode !== "observe" && m.tab === "Learning" && <Learning m={m} open={open} />}
          {m.tab === "Preferences" && <Preferences m={m} />}
          {m.tab === "Rules" && m.desktop && <Automation m={m} />}
          {m.tab === "History" && (
            <>
              <p>
                Today · {m.history.filter((r) => day(new Date(r.time * 1000)) === day(new Date())).length}{" "}
                applied changes
              </p>
              {m.history.map((r) => (
                <article key={r.tip}>
                  <strong>{r.message}</strong> · {new Date(r.time * 1000).toLocaleString()}
                  <p>{r.paths.join(" · ")}</p>
                  {canPropose(m.profile) && !m.history.some((h) => h.inverse_of === r.tip) && (
                    <button onClick={() => m.undo(r.tip)}>Review undo</button>
                  )}
                </article>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}

export function Contextual({ path, saving, open }: { path: string; saving: boolean } & Open) {
  const m = useContext(OrganizerContext);
  const [rows, setRows] = useState<Finding[]>([]);
  const [show, setShow] = useState(false);
  const enabled = !!m?.enabled && m.profile.mode !== "observe";
  const options = m ? JSON.stringify(query(m.profile)) : "";
  const read = m?.read;
  useEffect(() => {
    setRows([]);
    if (!read || !enabled || saving) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      read<Finding[]>({ kind: "related", query: { ...JSON.parse(options), path } })
        .then((matches) => {
          if (!cancelled) setRows(matches);
        })
        .catch(() => {
          if (!cancelled) setRows([]);
        });
    }, 650);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, path, saving, read, options, m?.version]);
  if (!m || !enabled || !rows.length) return null;
  return (
    <section className={styles.panel}>
      <button aria-expanded={show} onClick={() => setShow(!show)}>
        Related ideas · {rows.length}
      </button>
      {show &&
        rows
          .filter((f) => eligible(m.profile, f.id))
          .sort((a, b) => rank(m.scoped(b), m.profile) - rank(m.scoped(a), m.profile))
          .map((f) => <Evidence key={f.id} m={m} f={f} open={open} />)}
      {m.error && <p role="alert">{m.error}</p>}
    </section>
  );
}
