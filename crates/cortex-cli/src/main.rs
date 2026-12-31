//! cortex — the command-line face of a vault, for people and agents.
//!
//! Built on the same crate as the app, so whoever drives this sees exactly
//! what the user sees: the same frontmatter rules, the same link resolution,
//! the same views over collections. Every command takes `--json` for
//! machines; the default output is for people. `cortex mcp` serves the same
//! operations to an agent over the Model Context Protocol. The app follows
//! the filesystem, so anything written here shows up in it immediately.

mod mcp;
mod serve;
mod service;
mod ops;

use clap::{Parser, Subcommand};
use cortex_core::backlinks::Backlink;
use cortex_core::note::NoteEntry;
use cortex_core::search::SearchHit;
use ops::{NewNote, Vault};
use std::io::Read;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "cortex", version, about = "Work with a Cortex vault from the terminal")]
struct Cli {
    /// Vault root (default: walk up from the current directory)
    #[arg(long, global = true, env = "CORTEX_VAULT", value_name = "DIR")]
    vault: Option<PathBuf>,
    /// Machine-readable output
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run the latest organizer slot once, for use by a system scheduler
    Schedule {
        #[arg(long,default_value="02:00",value_parser=serve::parse_time)] at:chrono::NaiveTime,
        /// Allow already approved desktop rules, once per slot
        #[arg(long)] apply_approved:bool,
    },
    /// Export the local owner's briefing and organizer preferences, or clear them
    Preferences {
        #[arg(long, conflicts_with_all=["backup","restore"])] reset:bool,
        /// Save private owner data to a new file outside the vault
        #[arg(long, conflicts_with="restore")] backup: Option<PathBuf>,
        /// Import a trusted owner backup into an empty profile with reminders off
        #[arg(long)] restore: Option<PathBuf>,
    },
    /// Read scoped capture suggestions, related notes, connections, maintenance or change history
    Organize {
        #[arg(value_parser = ["inbox","loops","related","connections","maintenance","history"])]
        job: String,
        #[arg(long, default_value_t = 0)] offset: usize,
        #[arg(long, default_value = "")] path: String,
        #[arg(long, default_value = "")] query: String,
        #[arg(long)] vectors: bool,
        /// Use the configured local neural embedding service on port 11435
        #[arg(long)] neural: bool,
        #[arg(long)] at: Option<chrono::NaiveDate>,
    },
    /// Read today's commitments and a week-to-date review without changing the vault
    Brief {
        #[arg(long, value_name = "YYYY-MM-DD")]
        at: Option<chrono::NaiveDate>,
        /// Show the weekly review instead of the due queue (JSON includes both)
        #[arg(long)]
        weekly: bool,
    },
    /// Create a new vault and print its path — from the bundled starter (offline), or from a template
    Init {
        /// Directory to create; must be empty or absent (default: current directory)
        dir: Option<PathBuf>,
        /// Start from a template instead of the bundled starter: a folder, `owner/repo` on GitHub
        /// (e.g. frontal-cortex/vault-template), or any git URL. Its files are copied, its history is not.
        #[arg(long, value_name = "SRC")]
        template: Option<String>,
    },
    /// List notes, newest first
    Ls {
        /// Only notes under this folder, e.g. notes/work
        dir: Option<String>,
        #[arg(long = "type")]
        note_type: Option<String>,
        /// Only notes carrying this tag (frontmatter or inline #tag; a parent matches its children)
        #[arg(long)]
        tag: Option<String>,
    },
    /// Every tag in the vault with note counts, nested by `/`
    Tags,
    /// Full-text search over titles and bodies. Words prefix-match; "quoted
    /// phrases", -excluded, OR, and tag:x type:x path:x filters are understood.
    /// Quote the query (or use --) when a word starts with a dash
    Search { query: Vec<String> },
    /// Print a note — by path, title, or filename stem
    Show {
        target: String,
        /// Body only, without frontmatter
        #[arg(long)]
        body: bool,
    },
    /// Create a note and print its path
    New {
        title: String,
        /// Folder to create it in
        #[arg(long, default_value = "notes")]
        dir: String,
        #[arg(long = "type")]
        note_type: Option<String>,
        /// Tag (repeatable)
        #[arg(long = "tag")]
        tags: Vec<String>,
        /// Seed from templates/<name>.md ({{date}}, {{time}}, {{title}}, {{uuid}})
        #[arg(long)]
        template: Option<String>,
        /// Body text, or "-" to read it from stdin
        #[arg(long)]
        body: Option<String>,
    },
    /// Set frontmatter properties: key=value (YAML-typed); key+=v / key-=v add to or remove from a list; `key=` removes it.
    /// A missing collection row is created first (from its row template), so a tracker's day file needs no setup.
    Set {
        target: String,
        #[arg(required = true)]
        pairs: Vec<String>,
    },
    /// Trackers: habits and anything else logged per day. No collection: list the tracker views; with one: print its grid
    Tracker {
        /// Collection with a tracker view, e.g. habits
        collection: Option<String>,
        /// today | week | month | year (default: the view's own)
        #[arg(long)]
        range: Option<String>,
        /// Anchor the grid on this date instead of today (YYYY-MM-DD)
        #[arg(long, value_name = "DATE")]
        at: Option<String>,
        /// Which tracker view of the collection (default: the first)
        #[arg(long)]
        view: Option<String>,
        /// Tick this item (by title; a unique prefix will do) for --date or today, and print its streak
        #[arg(long, value_name = "ITEM")]
        log: Option<String>,
        /// Day to log for (default: today)
        #[arg(long, value_name = "DATE")]
        date: Option<String>,
        /// With --log: untick instead of tick
        #[arg(long)]
        off: bool,
    },
    /// Replace a note's body from stdin, keeping its frontmatter
    Write { target: String },
    /// Rewrite notes in canonical form (sorted frontmatter keys) — all notes if none given
    Fmt { targets: Vec<String> },
    /// Outgoing [[wiki links]] of a note, resolved
    Links { target: String },
    /// Notes that link to this one, with the lines the links are on
    Backlinks { target: String },
    /// Notes that name this one in plain text without linking to it
    Mentions {
        target: String,
        /// Turn every such mention into a [[link]] (rewrites the mentioning notes)
        #[arg(long)]
        link: bool,
    },
    /// Comment threads on a note (stored beside it in <note>.comments.yaml); open ones unless --all
    Comments {
        target: String,
        /// Include resolved threads
        #[arg(long)]
        all: bool,
    },
    /// Comment on a note: open a thread (anchored to a --quote of the text, or about the whole note), --reply in one, or --resolve / --reopen one
    Comment {
        target: String,
        /// The comment (not needed with --resolve / --reopen)
        text: Option<String>,
        /// Anchor the thread to this exact passage of the note's body
        #[arg(long, value_name = "TEXT")]
        quote: Option<String>,
        /// Which occurrence of --quote is meant, counting from 0
        #[arg(long, default_value_t = 0, requires = "quote")]
        occurrence: usize,
        /// Reply in this thread instead of opening a new one
        #[arg(long, value_name = "ID", conflicts_with_all = ["quote", "resolve", "reopen"])]
        reply: Option<String>,
        /// Mark this thread resolved
        #[arg(long, value_name = "ID", conflicts_with_all = ["quote", "reopen"])]
        resolve: Option<String>,
        /// Open this thread again
        #[arg(long, value_name = "ID", conflicts_with = "quote")]
        reopen: Option<String>,
    },
    /// Rename or move a note and rewrite every inbound [[link]] to follow it
    Mv {
        /// The note: path, title, or filename stem
        target: String,
        /// New path (`notes/x/plan.md`, `.md` optional) or a folder to move into (`notes/x/`)
        dest: String,
        /// Also set the note's title
        #[arg(long)]
        title: Option<String>,
    },
    /// List collections (databases), each with its description and whether it has an agent guide
    Collections,
    /// What to know before writing to a collection: its description, what each property means, and its `_agents.md`
    Guide {
        collection: String,
        /// Replace the guide (`collections/<name>/_agents.md`) with the text on stdin; empty removes it
        #[arg(long)]
        write: bool,
    },
    /// Query a collection the way the app's views do (a table, or a saved chart / stats view)
    View {
        collection: String,
        /// Run one of the collection's saved views by name (its keys, overridden by the flags below)
        #[arg(long)]
        view: Option<String>,
        /// e.g. 'status == active and priority > 2'
        #[arg(long)]
        filter: Option<String>,
        /// Section the rows by a property; with a date property, --bucket folds them
        #[arg(long)]
        group: Option<String>,
        /// day | week | month | quarter | year — how a date group folds
        #[arg(long)]
        bucket: Option<String>,
        /// field, or 'field desc' (repeatable)
        #[arg(long = "sort")]
        sort: Vec<String>,
        /// Comma-separated columns to show
        #[arg(long, value_delimiter = ',')]
        columns: Option<Vec<String>>,
        #[arg(long)]
        limit: Option<usize>,
        /// Summary row: field=function (repeatable or comma-separated) —
        /// count, sum, avg, min, max, percent_checked, empty, not_empty
        #[arg(long = "summary", value_delimiter = ',')]
        summary: Vec<String>,
    },
    /// Show a property schema (collection name or note type); lists them if none given
    Schema {
        key: Option<String>,
        #[command(subcommand)]
        action: Option<SchemaCmd>,
    },
    /// Working tree, sync state, recent commits and pending proposals
    Status,
    /// Package changes as a proposal: an agent/<name> branch the user reviews in the app
    Propose {
        name: String,
        /// Commit message (default: the name)
        #[arg(short, long)]
        message: Option<String>,
        /// Include every change in the working tree
        #[arg(long)]
        all: bool,
        /// Vault-relative paths to include
        paths: Vec<String>,
    },
    /// List pending proposals
    Proposals,
    /// Show what a proposal would change
    Diff { name: String },
    /// Merge a proposal into the current branch
    Apply { name: String },
    /// Delete a proposal without merging
    Discard { name: String },
    /// Show or change vault settings (.cortex/settings.yaml); prints them all if no subcommand
    Settings {
        #[command(subcommand)]
        action: Option<SettingsCmd>,
    },
    /// Which agent CLIs (claude, hermes, openclaw, …) are installed, for `terminal_command`
    Agents,
    /// Files under assets/ with how many notes reference each; --unused lists only the orphans (never deletes)
    Assets {
        /// Only assets no note references
        #[arg(long)]
        unused: bool,
    },
    /// Build a static site from the notes marked `publish: true` (or tagged `public`)
    ///
    /// Nothing is ever published on its own: this command is the act. With no
    /// target it only lists what would be published.
    Publish {
        /// Write the site into this directory (refuses a non-empty one it did not write, see --force)
        #[arg(long, value_name = "DIR", conflicts_with = "gh_pages")]
        out: Option<PathBuf>,
        /// Build and force-push the site as the `gh-pages` branch of the remote
        #[arg(long, conflicts_with = "out")]
        gh_pages: bool,
        /// Remote to push to with --gh-pages
        #[arg(long, default_value = "origin")]
        remote: String,
        /// Branch to push to with --gh-pages
        #[arg(long, default_value = "gh-pages")]
        branch: String,
        /// Write into a non-empty --out directory anyway (never deletes files it did not write)
        #[arg(long)]
        force: bool,
        /// Write .github/workflows/publish.yml — a manual "Run workflow" deploy to GitHub Pages
        #[arg(long)]
        github_action: bool,
    },
    /// Template packs: browse, install, update, remove, lint, author (see docs/marketplace.md)
    Packs {
        #[command(subcommand)]
        action: PacksCmd,
    },
    /// Import from elsewhere: a CSV into a collection, a folder of Markdown into notes/, or a Notion export zip
    Import {
        #[command(subcommand)]
        action: ImportCmd,
    },
    /// Serve the vault to an agent over MCP (stdio)
    Mcp,
    /// Serve the vault to your own devices as an installed web app, over Tailscale (docs/SERVE.md)
    ///
    /// Until Ctrl-C; or, with `--service install`, as a login service that
    /// keeps the same serve running.
    Serve {
        /// Keep this serve running as your own login service: `install` (with the
        /// serve flags to run it with), `remove`, or `status`. No root; macOS and Linux
        #[arg(long, value_enum, value_name = "ACTION")]
        service: Option<service::Action>,
        /// With `--service install`: a variable to carry into the service, as NAME (its
        /// value now) or NAME=VALUE; repeat for more. Never a secret
        #[arg(long, value_name = "NAME[=VALUE]", requires = "service")]
        env: Vec<String>,
        /// Run read-only organizer jobs without a connected browser
        #[arg(long,value_parser=serve::parse_time)] organize_at:Option<chrono::NaiveTime>,
        /// Run read-only briefings on this host even without a browser (local HH:MM)
        #[arg(long, value_parser = serve::parse_time)]
        brief_at: Option<chrono::NaiveTime>,
        /// Weekly review day for the host schedule
        #[arg(long, default_value = "sun")]
        review_day: chrono::Weekday,
        /// Port on 127.0.0.1 (default: the saved setting, else 4870)
        #[arg(long)]
        port: Option<u16>,
        /// The built frontend (default: $CORTEX_DIST, else this checkout's dist/)
        #[arg(long, value_name = "DIR")]
        dist: Option<PathBuf>,
        /// Sign devices in with a pairing code instead of their Tailscale login
        #[arg(long)]
        token: bool,
        /// A Tailscale login allowed in; repeat for more (default: this machine's own)
        #[arg(long, value_name = "LOGIN")]
        allow: Vec<String>,
        /// Let served devices use the terminal — a shell on this machine
        #[arg(long)]
        terminal: bool,
    },
}

#[derive(Subcommand)]
enum ImportCmd {
    /// A CSV file → collections/<name>/: one row note per record, typed frontmatter, schema written or merged
    Csv {
        file: PathBuf,
        /// Target collection (new or existing)
        #[arg(long, value_name = "NAME")]
        collection: String,
        /// Column that names each row (default: title / name, else the first column)
        #[arg(long, value_name = "COLUMN")]
        title: Option<String>,
        /// Override a column: 'Header=property', 'Header=property:type' (text number date checkbox select multi_select url), or 'Header=' to skip it
        #[arg(long = "map", value_name = "HEADER=PROP[:TYPE]")]
        maps: Vec<String>,
        /// Show the mapping and the first five rows; write nothing
        #[arg(long)]
        dry_run: bool,
    },
    /// A folder of Markdown (an Obsidian vault) → notes/<into>/, images into assets/; the source is never modified
    Markdown {
        dir: PathBuf,
        /// Folder under notes/ to import into (default: the source folder's name)
        #[arg(long, value_name = "NAME")]
        into: Option<String>,
        /// List what would be copied and skipped; write nothing
        #[arg(long)]
        dry_run: bool,
    },
    /// A Notion "Markdown & CSV" export (the zip, or its unpacked folder) → pages under notes/<into>/, each database a collection, images in assets/, plus an import report note
    Notion {
        /// The export zip, or the folder it unpacks to
        path: PathBuf,
        /// Folder under notes/ for the pages (default: notion); collections go to collections/<name>/
        #[arg(long, value_name = "NAME", default_value = "notion")]
        into: String,
        /// Report what would be written; write nothing
        #[arg(long)]
        dry_run: bool,
    },
}

#[derive(Subcommand)]
enum PacksCmd {
    /// Packs available to this vault: bundled plus the configured indexes
    List {
        /// Only packs of this tier: official | verified | community
        #[arg(long)]
        tier: Option<String>,
        /// Only installed packs
        #[arg(long)]
        installed: bool,
        /// Re-fetch the remote index instead of using the cache
        #[arg(long)]
        refresh: bool,
    },
    /// A pack's manifest, files, and what installing it would write here
    Show { id: String },
    /// Install a pack (never overwrites your files unless --force; schemas merge)
    Install {
        id: String,
        /// Overwrite templates that exist and are not from this pack
        #[arg(long)]
        force: bool,
        /// Print the plan and write nothing
        #[arg(long)]
        dry_run: bool,
    },
    /// Update installed packs to the newest version the indexes offer; files you edited are kept
    Update {
        /// One pack; default is every installed pack with an update
        id: Option<String>,
    },
    /// Remove a pack: deletes only the files it installed that you have not changed
    Remove { id: String },
    /// Clear a pack's data: move every row of its collections (examples and yours) to the trash, keeping its pages, views and schemas
    Clear {
        id: String,
        /// List the rows that would go, and move nothing
        #[arg(long)]
        dry_run: bool,
    },
    /// Check a pack directory (or every pack under packs/) against the format rules
    Lint {
        /// A pack directory, or a marketplace checkout containing packs/
        #[arg(default_value = ".")]
        path: PathBuf,
    },
    /// Start a pack from something in this vault: --from templates/x.md or --from collections/name
    New {
        id: String,
        #[arg(long, value_name = "PATH")]
        from: String,
        /// Where to write the pack directory (default: current directory)
        #[arg(long, default_value = ".")]
        out: PathBuf,
    },
    /// Regenerate index.json from packs/ and tiers.yaml (what the marketplace repo's CI runs)
    Index {
        /// Marketplace checkout (contains packs/)
        #[arg(default_value = ".")]
        path: PathBuf,
        /// Where pack files are served from, absolute or relative to index.json
        #[arg(long, default_value = "packs/")]
        base: String,
    },
    /// Re-fetch the remote index now
    Refresh,
}

#[derive(Subcommand)]
enum SchemaCmd {
    /// Rename a property everywhere: the schema, every row, the views, and the rollups / formulas that use it
    Rename {
        /// Collection name or note type
        key: String,
        old: String,
        new: String,
    },
    /// Delete a property from the schema, every row and every view (refused while a rollup or formula uses it)
    Rm {
        /// Collection name or note type
        key: String,
        name: String,
    },
    /// Say what a collection (or, with --property, one of its properties) means — the schema's `description:`
    Describe {
        /// Collection name or note type
        key: String,
        /// A sentence or two; "" clears it
        text: String,
        /// Describe this property instead of the collection itself
        #[arg(long, short)]
        property: Option<String>,
    },
}

#[derive(Subcommand)]
enum SettingsCmd {
    /// Print one setting; `keybindings.<id>` reads a single override
    Get { key: String },
    /// Set settings: key=value (typed per key; `keybindings.<id>=<keys>`, empty value removes); prints the file
    Set {
        #[arg(required = true)]
        pairs: Vec<String>,
    },
    /// Every setting with its default and meaning
    Describe,
}

type Result<T> = ops::Result<T>;

fn main() {
    if let Err(e) = run() {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let cli = Cli::parse();
    let out = Out { json: cli.json };

    // `init` is the one command that runs outside a vault: it makes one.
    if let Cmd::Init { dir, template } = &cli.cmd {
        let dir = dir.clone().or_else(|| cli.vault.clone()).unwrap_or_else(|| PathBuf::from("."));
        let root = ops::init(dir, template.clone())?;
        if out.json { return out.emit(&serde_json::json!({ "path": root })); }
        println!("{}", root.display());
        return Ok(());
    }

    // `packs lint` and `packs index` work on a directory — a pack, or a
    // marketplace checkout — and need no vault: CI and contributors run them
    // outside one.
    if let Cmd::Packs { action: PacksCmd::Lint { path } } = &cli.cmd {
        return packs_lint(&out, path.clone());
    }
    if let Cmd::Packs { action: PacksCmd::Index { path, base } } = &cli.cmd {
        return packs_index(&out, path.clone(), base.clone());
    }

    // `serve --service status` outside a vault lists every service this
    // account has, which is also how one whose vault has moved is found.
    if let Cmd::Serve { service: Some(service::Action::Status), .. } = &cli.cmd {
        if cli.vault.is_none() && Vault::open(None).is_err() {
            return service::status_all(out.json);
        }
    }

    let v = Vault::open(cli.vault)?;

    match cli.cmd {
        Cmd::Schedule {at,apply_approved}=>out.emit(&cortex_app::commands::organize::schedule::once(&v.root,at,apply_approved)?),
        Cmd::Preferences {reset,backup,restore}=>{
            use cortex_app::ctx::{AppCtx,AppDirs,APP_IDENTIFIER};
            let ctx=AppCtx::new(AppDirs::for_identifier(APP_IDENTIFIER));
            if let Some(file)=backup {
                cortex_app::personal::backup::save(&ctx,&v.root,&file)?;
                out.emit(&serde_json::json!({"saved":true}))
            } else if let Some(file)=restore {
                cortex_app::personal::backup::restore(&ctx,&v.root,&file)?;
                out.emit(&serde_json::json!({"restored":true,"briefing":"disabled"}))
            } else {
                out.emit(&cortex_app::personal::owner(&ctx,&v.root,reset)?)
            }
        }
        Cmd::Organize { job, offset, path, query, vectors, neural, at } => {
            use cortex_core::intelligence::{organizer, retrieval, proposals};
            let q = retrieval::Query { path, text: query, vectors, neural, at, ..Default::default() };
            let retrieve=|run:fn(&std::path::Path,&retrieval::Query)->cortex_core::error::Result<Vec<retrieval::Finding>>|{
                match run(&v.root,&q){
                    Err(e) if neural=>{eprintln!("Neural retrieval failed ({e}). Using offline matches.");run(&v.root,&retrieval::Query{neural:false,..q.clone()})},
                    result=>result
                }
            };
            match job.as_str() {
                "loops" => out.emit(&organizer::loops(&v.root)?),
                "inbox" => out.emit(&organizer::inbox(&v.root, offset, 25)?),
                "related" => out.emit(&retrieve(retrieval::related)?),
                "connections" => out.emit(&retrieve(retrieval::connections)?),
                "maintenance" => out.emit(&retrieval::maintain(&v.root, &q)?),
                _ => out.emit(&proposals::history(&cortex_core::git::open(&v.root)?)?),
            }
        }
        Cmd::Brief { at, weekly } => {
            let b = cortex_core::intelligence::brief(&v.root, at.unwrap_or_else(|| chrono::Local::now().date_naive()))?;
            if out.json { return out.emit(&b); }
            println!("Briefing · {}", b.date);
            let groups = if weekly {
                vec![("Completed", &b.completed), ("Remaining", &b.remaining), ("Follow-ups", &b.followups), ("Uncategorized captures", &b.captures)]
            } else { vec![("Due", &b.queue)] };
            for (label, items) in groups {
                println!("{label} ({})", items.len());
                for i in items {
                    println!("  {} {}  {}  [{}]", i.reason, i.date.map(|d|d.to_string()).unwrap_or_default(), i.title, i.path);
                }
            }
            if weekly { for path in &b.reviews { println!("Weekly Review · {path}"); } }
            if b.skipped > 0 { eprintln!("Skipped {} unreadable entries", b.skipped); }
            Ok(())
        }
        Cmd::Init { .. } => unreachable!("handled above"),
        Cmd::Ls { dir, note_type, tag } => {
            out.notes(&v.list(dir.as_deref(), note_type.as_deref(), tag.as_deref()))
        }
        Cmd::Tags => out.tags(&v.tags()),
        Cmd::Search { query } => out.hits(&v.search(&query.join(" "))?),
        Cmd::Show { target, body } => {
            if out.json { out.emit(&v.read(&target)?) }
            else if body { print!("{}", v.read(&target)?.body); Ok(()) }
            else { print!("{}", v.raw(&target)?); Ok(()) }
        }
        Cmd::New { title, dir, note_type, tags, template, body } => {
            let body = match body.as_deref() {
                Some("-") => Some(read_stdin()?),
                other => other.map(str::to_string),
            };
            let note = v.create(NewNote { title, dir: Some(dir), note_type, tags, template, body })?;
            if out.json { out.emit(&note) } else { println!("{}", note.path); Ok(()) }
        }
        Cmd::Set { target, pairs } => {
            let (note, created) = v.apply_pairs(&target, &pairs)?;
            if created && !out.json { eprintln!("created {}", note.path); }
            if out.json { out.emit(&note.frontmatter) }
            else { print!("{}", serde_yaml::to_string(&note.frontmatter)?); Ok(()) }
        }
        Cmd::Tracker { collection, range, at, view, log, date, off } => tracker(&v, &out, collection, range, at, view, log, date, off),
        Cmd::Write { target } => {
            let note = v.write_body(&target, &read_stdin()?)?;
            if out.json { out.emit(&note) } else { println!("{}", note.path); Ok(()) }
        }
        Cmd::Fmt { targets } => {
            let report = v.fmt(&targets)?;
            if out.json { out.emit(&report) }
            else {
                for p in &report.rewritten { println!("{p}"); }
                eprintln!("{} of {} rewritten", report.rewritten.len(), report.checked);
                Ok(())
            }
        }
        Cmd::Links { target } => {
            let links = v.links(&target)?;
            if out.json { return out.emit(&links); }
            table(&["LINK", "PATH"], links.iter().map(|l| vec![
                l.target.clone(), l.path.clone().unwrap_or_else(|| "(unresolved)".into()),
            ]).collect());
            Ok(())
        }
        Cmd::Backlinks { target } => out.backlinks(&v.backlinks(&target)?),
        Cmd::Mentions { target, link } => {
            let mentions = v.unlinked_mentions(&target)?;
            if !link {
                return out.backlinks(&mentions);
            }
            let mut linked = Vec::new();
            for m in &mentions {
                let n = v.link_mentions(&m.entry.path, &target)?;
                if n > 0 { linked.push((m.entry.path.clone(), n)); }
            }
            if out.json { return out.emit(&linked); }
            for (p, n) in &linked { println!("{p}\t{n}"); }
            eprintln!("{} mention(s) linked in {} note(s)", linked.iter().map(|(_, n)| n).sum::<usize>(), linked.len());
            Ok(())
        }
        Cmd::Comments { target, all } => {
            let (note, threads) = v.comments(&target)?;
            let threads: Vec<_> = threads.into_iter().filter(|t| all || !t.resolved).collect();
            if out.json { return out.emit(&threads); }
            let first_line = |s: &str| s.lines().next().unwrap_or("").to_string();
            table(&["ID", "STATUS", "ANCHOR", "AUTHOR", "COMMENT", "REPLIES"], threads.iter().map(|t| {
                let anchor = match &t.anchor {
                    None => "(whole note)".to_string(),
                    Some(a) if cortex_core::comments::locate(&note.body, a).is_some() => format!("\"{}\"", first_line(&a.quote)),
                    Some(a) => format!("\"{}\" (not in the note any more)", first_line(&a.quote)),
                };
                vec![
                    t.id.clone(), if t.resolved { "resolved".into() } else { "open".into() }, anchor,
                    t.author.clone(), first_line(&t.text), t.replies.len().to_string(),
                ]
            }).collect());
            if !all {
                let hidden = cortex_core::comments::load(&v.root, &note.path)?.iter().filter(|t| t.resolved).count();
                if hidden > 0 { eprintln!("{hidden} resolved thread{} hidden (--all shows them)", if hidden == 1 { "" } else { "s" }); }
            }
            Ok(())
        }
        Cmd::Comment { target, text, quote, occurrence, reply, resolve, reopen } => {
            let thread = if let Some(id) = resolve {
                v.resolve_comment(&target, &id, true)?
            } else if let Some(id) = reopen {
                v.resolve_comment(&target, &id, false)?
            } else {
                let text = text.ok_or("the comment text is missing")?;
                match reply {
                    Some(id) => v.reply_comment(&target, &id, &text)?,
                    None => v.comment(&target, &text, quote.as_deref(), occurrence)?,
                }
            };
            if out.json { return out.emit(&thread); }
            println!("{}", thread.id);
            Ok(())
        }
        Cmd::Mv { target, dest, title } => {
            let r = v.mv(&target, &dest, title.as_deref())?;
            if out.json { return out.emit(&r); }
            if r.old_path != r.new_path { println!("{} → {}", r.old_path, r.new_path); }
            if r.old_title != r.new_title { println!("'{}' → '{}'", r.old_title, r.new_title); }
            for p in &r.rewritten { println!("  relinked {p}"); }
            if r.committed { eprintln!("committed: {}", r.commit_message()); }
            Ok(())
        }
        Cmd::Collections => {
            let list = v.collections();
            if out.json { return out.emit(&list); }
            let width = list.iter().map(|c| c.name.chars().count()).max().unwrap_or(0);
            for c in list {
                let mut note = c.description.clone().unwrap_or_default();
                if c.guide.is_some() { note.push_str(if note.is_empty() { "[guide]" } else { " [guide]" }); }
                if note.is_empty() { println!("{}", c.name); } else { println!("{:<width$}  {note}", c.name); }
            }
            Ok(())
        }
        Cmd::Guide { collection, write } => {
            if write {
                let path = v.write_guide(&collection, &read_stdin()?)?;
                if out.json { return out.emit(&serde_json::json!({ "guide": path })); }
                println!("{path}");
                return Ok(());
            }
            let g = v.guide(&collection)?;
            if out.json { out.emit(&g) } else { print!("{}", cortex_core::guide::render(&g)); Ok(()) }
        }
        Cmd::View { collection, view, filter, sort, columns, group, bucket, limit, summary } => {
            let summary: Vec<(String, String)> = summary.iter().map(|s| match s.split_once('=') {
                Some((f, func)) if !f.trim().is_empty() && !func.trim().is_empty() => Ok((f.trim().to_string(), func.trim().to_string())),
                _ => Err(format!("--summary expects field=function, got '{s}'")),
            }).collect::<std::result::Result<_, _>>()?;
            let run = v.view(&collection, &ops::ViewQuery { view, filter, sort, columns, group, bucket, limit, summary })?;
            if out.json { return out.emit(&run); }
            match run {
                ops::ViewRun::Stats(s) => {
                    let rows = s.stats.iter().map(|st| vec![st.label.clone(), stat_text(st), st.error.clone().unwrap_or_default()]).collect();
                    table(&["Stat", "Value", ""], rows);
                }
                ops::ViewRun::Chart(c) => {
                    if c.series.is_empty() {
                        let round = matches!(c.chart_type.as_str(), "donut" | "pie");
                        let total: f64 = c.points.iter().map(|p| p.y.max(0.0)).sum();
                        let rows = c.points.iter().map(|p| {
                            let mut r = vec![p.x.clone(), num_text(p.y)];
                            if round { r.push(if total > 0.0 { format!("{}%", num_text(p.y.max(0.0) / total * 100.0)) } else { "—".into() }); }
                            r
                        }).collect();
                        let mut headers = vec![c.x_label.as_str(), c.y_label.as_str()];
                        if round { headers.push("Share"); }
                        table(&headers, rows);
                    } else {
                        let mut xs: Vec<&str> = Vec::new();
                        for s in &c.series { for p in &s.points { if !xs.contains(&p.x.as_str()) { xs.push(&p.x); } } }
                        let headers: Vec<&str> = std::iter::once(c.x_label.as_str()).chain(c.series.iter().map(|s| s.name.as_str())).collect();
                        let rows = xs.iter().map(|x| std::iter::once(x.to_string()).chain(c.series.iter().map(|s| s.points.iter().find(|p| p.x == *x).map(|p| num_text(p.y)).unwrap_or_default())).collect()).collect();
                        table(&headers, rows);
                    }
                }
                ops::ViewRun::Table(t) => {
                    let headers: Vec<&str> = std::iter::once("ID").chain(t.columns.iter().map(|c| c.key.as_str())).collect();
                    let row_line = |r: &cortex_core::data::ResolvedRow| -> Vec<String> {
                        std::iter::once(r.id.clone())
                            .chain(t.columns.iter().map(|c| r.cells.get(&c.key).map(|v| cell_text(v, c)).unwrap_or_default()))
                            .collect()
                    };
                    // A summary row sits under the columns it summarises, labelled by function.
                    let summary_line = |values: &std::collections::BTreeMap<String, serde_json::Value>| -> Vec<String> {
                        std::iter::once(String::new()).chain(t.columns.iter().map(|c| {
                            t_summary_func(&t, &c.key).and_then(|func| values.get(&c.key).map(|v| format!("{func}: {}", json_text(v)))).unwrap_or_default()
                        })).collect()
                    };
                    if t.groups.is_empty() {
                        let mut rows: Vec<Vec<String>> = t.rows.iter().map(row_line).collect();
                        if !t.summary.is_empty() { rows.push(summary_line(&t.summary)); }
                        table(&headers, rows);
                    } else {
                        // One section per group, newest bucket or first option first, each with its own summary.
                        let by_id: std::collections::BTreeMap<&str, &cortex_core::data::ResolvedRow> = t.rows.iter().map(|r| (r.id.as_str(), r)).collect();
                        for g in &t.groups {
                            println!("── {} ({})", g.label, g.row_ids.len());
                            let mut rows: Vec<Vec<String>> = g.row_ids.iter().filter_map(|id| by_id.get(id.as_str())).map(|r| row_line(r)).collect();
                            if !g.summary.is_empty() { rows.push(summary_line(&g.summary)); }
                            table(&headers, rows);
                        }
                        if !t.summary.is_empty() {
                            println!("── total ({})", t.rows.len());
                            table(&headers, vec![summary_line(&t.summary)]);
                        }
                    }
                }
            }
            Ok(())
        }
        Cmd::Schema { key, action } => match (action, key) {
            (Some(SchemaCmd::Rename { key, old, new }), _) => {
                let c = v.rename_property(&key, &old, &new)?;
                if out.json { out.emit(&c) } else { println!("renamed {key}.{old} → {new}: {}", property_change(&c)); Ok(()) }
            }
            (Some(SchemaCmd::Rm { key, name }), _) => {
                let c = v.delete_property(&key, &name)?;
                if out.json { out.emit(&c) } else { println!("removed {key}.{name}: {}", property_change(&c)); Ok(()) }
            }
            (Some(SchemaCmd::Describe { key, text, property }), _) => {
                let s = v.describe(&key, property.as_deref(), &text)?;
                if out.json { out.emit(&s) } else { print!("{}", serde_yaml::to_string(&s)?); Ok(()) }
            }
            (None, Some(k)) => {
                let s = v.schema(&k)?;
                if out.json { out.emit(&s) } else { print!("{}", serde_yaml::to_string(&s)?); Ok(()) }
            }
            (None, None) => {
                let keys = v.schemas();
                if out.json { out.emit(&keys) } else { for k in keys { println!("{k}"); } Ok(()) }
            }
        },
        Cmd::Status => {
            let r = v.status()?;
            if out.json { return out.emit(&r); }
            let s = &r.status;
            let changed = s.staged.len() + s.unstaged.len() + s.untracked.len();
            if changed == 0 { println!("clean"); } else {
                println!("{changed} changed:");
                for f in s.staged.iter().chain(&s.unstaged).chain(&s.untracked) { println!("  {f}"); }
            }
            if s.ahead + s.behind > 0 { println!("sync: {} to push, {} to pull", s.ahead, s.behind); }
            if !r.proposals.is_empty() {
                println!("proposals:");
                for p in &r.proposals {
                    println!("  {} — {} ({} commit{}{})", p.name, p.description, p.commit_count,
                        if p.commit_count == 1 { "" } else { "s" }, if p.remote { ", on origin" } else { "" });
                }
            }
            if !r.log.is_empty() {
                println!("recent:");
                for c in &r.log { println!("  {} {}", c.hash.get(..7).unwrap_or(&c.hash), c.message); }
            }
            Ok(())
        }
        Cmd::Propose { name, message, all, paths } => {
            let branch = v.propose(&name, message.as_deref(), &paths, all)?;
            if out.json { out.emit(&serde_json::json!({ "branch": branch })) } else {
                println!("{branch}");
                eprintln!("Proposal created. The user reviews it in the app (or: cortex diff / apply / discard).");
                Ok(())
            }
        }
        Cmd::Proposals => {
            let list = v.proposals()?;
            if out.json { return out.emit(&list); }
            table(&["BRANCH", "DESCRIPTION", "COMMITS", "WHERE"], list.iter().map(|p| vec![
                p.name.clone(), p.description.clone(), p.commit_count.to_string(),
                if p.remote { "origin".into() } else { "local".into() },
            ]).collect());
            Ok(())
        }
        Cmd::Diff { name } => {
            let d = v.diff(&name)?;
            if out.json { return out.emit(&d); }
            println!("# {} — {} ({})\n", d.message, d.author, d.hash);
            print!("{}", d.patch);
            Ok(())
        }
        Cmd::Apply { name } => {
            let b = v.apply(&name)?;
            if out.json { out.emit(&serde_json::json!({ "applied": b })) } else { println!("applied {b}"); Ok(()) }
        }
        Cmd::Discard { name } => {
            let b = v.discard(&name)?;
            if out.json { out.emit(&serde_json::json!({ "discarded": b })) } else { println!("discarded {b}"); Ok(()) }
        }
        Cmd::Settings { action } => match action {
            None => out.settings(&v.settings()?),
            Some(SettingsCmd::Get { key }) => {
                let value = v.setting(&key)?;
                if out.json { return out.emit(&value); }
                match &value {
                    serde_yaml::Value::Null => println!(),
                    serde_yaml::Value::String(s) => println!("{s}"),
                    serde_yaml::Value::Mapping(_) | serde_yaml::Value::Sequence(_) => print!("{}", serde_yaml::to_string(&value)?),
                    other => println!("{}", serde_yaml::to_string(other)?.trim_end()),
                }
                Ok(())
            }
            Some(SettingsCmd::Set { pairs }) => {
                let edits = pairs
                    .iter()
                    .map(|p| p.split_once('=').ok_or_else(|| format!("expected key=value, got '{p}'")))
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out.settings(&v.update_settings(edits)?)
            }
            Some(SettingsCmd::Describe) => {
                let defaults = cortex_core::settings::to_value(&cortex_core::settings::Settings::default())?;
                let rows: Vec<(&str, String, &str)> = cortex_core::settings::describe()
                    .into_iter()
                    .map(|(k, d)| {
                        let dv = defaults.get(k).cloned().unwrap_or(serde_yaml::Value::Null);
                        (k, yaml_scalar(&dv), d)
                    })
                    .collect();
                if out.json {
                    return out.emit(&rows.iter().map(|(k, dv, d)| serde_json::json!({ "key": k, "default": dv, "description": d })).collect::<Vec<_>>());
                }
                table(&["KEY", "DEFAULT", "DESCRIPTION"], rows.into_iter().map(|(k, dv, d)| vec![k.into(), dv, d.into()]).collect());
                Ok(())
            }
        },
        Cmd::Assets { unused } => {
            let mut assets = v.assets()?;
            if unused { assets.retain(|a| a.references == 0); }
            if out.json { return out.emit(&assets); }
            table(&["PATH", "SIZE", "TYPE", "REFS"], assets.iter().map(|a| vec![
                a.path.clone(), a.size.to_string(), a.mime.clone(), a.references.to_string(),
            ]).collect());
            Ok(())
        }
        Cmd::Agents => {
            let agents = v.agents();
            if out.json { return out.emit(&agents); }
            table(&["ID", "LABEL", "COMMAND", "FOUND", "PATH"], agents.iter().map(|a| vec![
                a.id.clone(), a.label.clone(), a.command.clone(),
                if a.found { "yes".into() } else { "no".into() }, a.path.clone().unwrap_or_default(),
            ]).collect());
            Ok(())
        }
        Cmd::Publish { out: out_dir, gh_pages, remote, branch, force, github_action } => {
            use cortex_core::publish;
            if github_action {
                let p = publish::write_github_action(&v.root)?;
                if out.json { return out.emit(&serde_json::json!({ "written": p })); }
                println!("wrote {}\nEnable it: GitHub → Settings → Pages → Source: GitHub Actions, then Actions → Publish → Run workflow.", p.display());
                return Ok(());
            }
            let pages_table = |pages: &[publish::PublishEntry]| {
                table(&["PATH", "TITLE", "URL"], pages.iter().map(|e| vec![e.path.clone(), e.title.clone(), e.url.clone()]).collect());
            };
            if let Some(dir) = out_dir {
                let r = publish::build(&v.root, &dir, force)?;
                if out.json { return out.emit(&r); }
                pages_table(&r.pages);
                println!("\n{} page(s), {} asset(s) → {}{}", r.pages.len(), r.assets.len(), r.out_dir.display(),
                    if r.removed.is_empty() { String::new() } else { format!(" ({} stale file(s) removed)", r.removed.len()) });
                Ok(())
            } else if gh_pages {
                let r = publish::push_gh_pages(&v.root, &remote, &branch)?;
                if out.json { return out.emit(&r); }
                pages_table(&r.report.pages);
                println!("\n{} page(s) pushed to {} ({})", r.report.pages.len(), r.branch, r.remote_url);
                match r.url {
                    Some(u) => println!("GitHub Pages (once enabled for the {} branch): {u}", r.branch),
                    None => println!("Point your static host at the {} branch.", r.branch),
                }
                Ok(())
            } else {
                let pages = v.publish_preview()?;
                if out.json { return out.emit(&pages); }
                if pages.is_empty() {
                    println!("Nothing is marked for publishing. Add `publish: true` to a note's frontmatter (or the `public` tag), then run `cortex publish --out DIR`.");
                } else {
                    pages_table(&pages);
                    println!("\n{} note(s) would be published. Run with --out DIR or --gh-pages to build.", pages.len());
                }
                Ok(())
            }
        }
        Cmd::Packs { action } => packs(&v, &out, action),
        Cmd::Import { action } => import(&v, &out, action),
        Cmd::Mcp => tokio::runtime::Runtime::new()?.block_on(mcp::serve(v)),
        Cmd::Serve { service: action, env, port, dist, token, allow, terminal, organize_at, brief_at, review_day } => {
            let run = service::Action::Run;
            let args = serve::ServeArgs { port, dist, token, allow, terminal, organize_at, brief_at, review_day, service: action == Some(run) };
            match action.filter(|a| *a != run) {
                Some(action) => service::run(out.json, &v, action, args, env),
                None => tokio::runtime::Runtime::new()?.block_on(serve::serve(v, args)),
            }
        }
    }
}

fn import(v: &Vault, out: &Out, action: ImportCmd) -> Result<()> {
    use cortex_core::import as im;
    let skipped = |list: &[im::Skipped]| {
        if !list.is_empty() {
            println!("skipped {}:", list.len());
            for s in list { println!("  {}  ({})", s.path, s.reason); }
        }
    };
    match action {
        ImportCmd::Csv { file, collection, title, maps, dry_run } => {
            let opts = Vault::csv_options(&collection, title.as_deref(), &maps)?;
            if dry_run {
                let plan = v.import_csv_plan(&file, &opts)?;
                if out.json { return out.emit(&plan); }
                println!("{} row(s) → collections/{}/ ({}); title from '{}'", plan.rows, plan.collection,
                    if plan.exists { "existing" } else { "new" }, plan.title_column);
                table(&["COLUMN", "PROPERTY", "TYPE", "OPTIONS"], plan.columns.iter().map(|c| vec![
                    c.header.clone(), if c.property.is_empty() { "(skipped)".into() } else { c.property.clone() },
                    if c.property.is_empty() { String::new() } else { c.ty.clone() }, c.options.join(", "),
                ]).collect());
                if !plan.schema_added.is_empty() {
                    println!("\nschema {}: {}", if plan.schema_exists { "gains" } else { "created with" }, plan.schema_added.join(", "));
                }
                let keys: Vec<String> = plan.preview.iter().flat_map(|r| r.frontmatter.keys().cloned()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
                let headers: Vec<&str> = std::iter::once("PATH").chain(keys.iter().map(String::as_str)).collect();
                println!("\nfirst {} of {} row(s):", plan.preview.len(), plan.rows);
                table(&headers, plan.preview.iter().map(|r| {
                    std::iter::once(r.path.clone()).chain(keys.iter().map(|k| r.frontmatter.get(k).map(json_text).unwrap_or_default())).collect()
                }).collect());
                skipped(&plan.skipped);
                println!("\nDry run — nothing written. Run again without --dry-run to import.");
                return Ok(());
            }
            let r = v.import_csv(&file, &opts)?;
            if out.json { return out.emit(&r); }
            for p in &r.written { println!("{p}"); }
            println!("{} row(s) written to collections/{}/{}{}", r.written.len(), r.collection,
                if r.index_created { ", _index.md created" } else { "" },
                if r.schema_added.is_empty() { String::new() } else { format!(", schema: +{}", r.schema_added.join(", +")) });
            skipped(&r.skipped);
            Ok(())
        }
        ImportCmd::Markdown { dir, into, dry_run } => {
            let into = match into {
                Some(i) => i,
                None => dir.canonicalize().ok().and_then(|d| d.file_name().map(|n| n.to_string_lossy().into_owned()))
                    .ok_or("cannot name the destination from the folder; pass --into NAME")?,
            };
            let r = v.import_markdown(&dir, &into, dry_run)?;
            if out.json { return out.emit(&r); }
            for p in &r.notes { println!("{p}"); }
            println!("{} note(s){} → {}/, {} image(s) → assets/", r.notes.len(), if dry_run { " would be copied" } else { " copied" }, r.dest, r.assets.len());
            skipped(&r.skipped);
            if !r.unresolved.is_empty() {
                println!("images not found (left as written): {}", r.unresolved.join(", "));
            }
            if dry_run { println!("Dry run — nothing written."); }
            Ok(())
        }
        ImportCmd::Notion { path, into, dry_run } => {
            let r = v.import_notion(&path, &into, dry_run)?;
            if out.json { return out.emit(&r); }
            let verb = if dry_run { "would be written" } else { "written" };
            for p in &r.notes { println!("{p}"); }
            println!("{} page(s) {verb} → {}/", r.notes.len(), r.dest);
            for c in &r.collections {
                println!("collections/{}/ ({}): {} of {} row(s) {verb}{}{}", c.name, c.title, c.written.len(), c.rows,
                    if c.index_created { ", _index.md created" } else { "" },
                    if c.schema_added.is_empty() { String::new() } else { format!(", schema: +{}", c.schema_added.join(", +")) });
            }
            println!("{} image(s) → assets/", r.assets.len());
            if !r.unmapped.is_empty() {
                println!("could not be mapped {}:", r.unmapped.len());
                for u in &r.unmapped { println!("  {}  — {}", u.subject, u.detail); }
            }
            if !r.unresolved.is_empty() {
                println!("links left as written {}:", r.unresolved.len());
                for u in &r.unresolved { println!("  {u}"); }
            }
            skipped(&r.skipped);
            if let Some(p) = &r.report { println!("report: {p}"); }
            if dry_run { println!("Dry run — nothing written."); }
            Ok(())
        }
    }
}

fn packs(v: &Vault, out: &Out, action: PacksCmd) -> Result<()> {
    use cortex_core::marketplace as mk;
    let tier_label = |t: mk::Tier| match t { mk::Tier::Official => "official", mk::Tier::Verified => "verified", mk::Tier::Community => "community" };
    match action {
        PacksCmd::List { tier, installed, refresh } => {
            let cat = v.packs_catalog(refresh)?;
            let rows: Vec<&mk::CatalogEntry> = cat.entries.iter()
                .filter(|e| tier.as_deref().map_or(true, |t| tier_label(e.tier) == t))
                .filter(|e| !installed || e.installed_version.is_some())
                .collect();
            if out.json { return out.emit(&rows); }
            table(&["ID", "NAME", "KIND", "TIER", "VERSION", "INSTALLED", "SUMMARY"], rows.iter().map(|e| vec![
                e.manifest.id.clone(), e.manifest.name.clone(), format!("{:?}", e.manifest.kind).to_lowercase(), tier_label(e.tier).into(),
                e.manifest.version.clone(),
                match (&e.installed_version, e.update_available) { (Some(v), true) => format!("{v} → update"), (Some(v), false) => v.clone(), _ => String::new() },
                e.manifest.summary.clone(),
            ]).collect());
            for (url, err) in &cat.errors { eprintln!("warning: {url}: {err} (showing bundled packs)"); }
            Ok(())
        }
        PacksCmd::Show { id } => {
            let pack = v.packs_resolve(&id)?;
            let plan = mk::plan(&v.root, &pack, false);
            if out.json { return out.emit(&serde_json::json!({ "pack": pack, "plan": plan })); }
            let m = &pack.manifest;
            println!("{} ({})  v{}  {:?}  {}  {}", m.name, m.id, m.version, m.kind, tier_label(pack.tier), m.license);
            println!("{}\n", m.summary);
            if !m.description.trim().is_empty() { println!("{}\n", m.description.trim()); }
            if !m.credits.is_empty() { println!("Credits: {}\n", m.credits); }
            println!("Installing here would:");
            for s in &plan.steps {
                let what = match &s.action { mk::Action::Write => "write".to_string(), mk::Action::Overwrite => "overwrite (ours)".into(), mk::Action::Merge => "merge schema".into(), mk::Action::Skip { reason } => format!("skip — {reason}") };
                println!("  {:<44} {}", s.dest, what);
            }
            Ok(())
        }
        PacksCmd::Install { id, force, dry_run } => {
            let pack = v.packs_resolve(&id)?;
            if dry_run {
                let plan = mk::plan(&v.root, &pack, force);
                if out.json { return out.emit(&plan); }
                for s in &plan.steps { println!("{:<44} {:?}", s.dest, s.action); }
                return Ok(());
            }
            let reports = v.packs_install(&pack, force)?;
            if out.json { return out.emit(&reports); }
            for r in &reports {
                println!("installed {} {}", r.id, r.version);
                for w in &r.written { println!("  + {w}"); }
                for m in &r.merged { println!("  ~ {m} (schema merged)"); }
                for (s, why) in &r.skipped { println!("  - {s} (skipped: {why})"); }
            }
            Ok(())
        }
        PacksCmd::Update { id } => {
            let reports = v.packs_update(id.as_deref())?;
            if out.json { return out.emit(&reports); }
            if reports.is_empty() { println!("everything is up to date"); }
            for r in &reports {
                println!("updated {} {} → {}", r.id, r.from, r.to);
                for f in &r.replaced { println!("  ~ {f}"); }
                for f in &r.added { println!("  + {f}"); }
                for f in &r.kept { println!("  = {f} (kept your version)"); }
            }
            Ok(())
        }
        PacksCmd::Remove { id } => {
            let r = mk::remove(&v.root, &id)?;
            if out.json { return out.emit(&r); }
            println!("removed {}", r.id);
            for f in &r.removed { println!("  - {f}"); }
            for f in &r.kept { println!("  = {f} (edited since install, kept)"); }
            Ok(())
        }
        PacksCmd::Clear { id, dry_run } => {
            let r = mk::clear(&v.root, &id, dry_run)?;
            if out.json { return out.emit(&r); }
            if r.total() == 0 { println!("nothing to clear: {}'s collections are empty", r.id); }
            for c in r.collections.iter().filter(|c| !c.rows.is_empty()) {
                if dry_run { for row in &c.rows { println!("  - {row}"); } }
                println!("{} {} row{} from {}", if dry_run { "would trash" } else { "trashed" }, c.rows.len(), if c.rows.len() == 1 { "" } else { "s" }, c.collection);
            }
            if !dry_run && r.total() > 0 { println!("restore any of them from the trash"); }
            Ok(())
        }
        PacksCmd::Lint { path } => packs_lint(out, path),
        PacksCmd::New { id, from, out: out_dir } => {
            let dir = mk::export(&v.root, &id, &from, &out_dir)?;
            if out.json { return out.emit(&serde_json::json!({ "path": dir })); }
            println!("wrote {}\nEdit manifest.yaml (summary, description, tags), add seeds if you like, then: cortex packs lint {}", dir.display(), dir.display());
            Ok(())
        }
        PacksCmd::Index { path, base } => packs_index(out, path, base),
        PacksCmd::Refresh => {
            let cat = v.packs_catalog(true)?;
            if out.json { return out.emit(&serde_json::json!({ "packs": cat.entries.len(), "errors": cat.errors, "generated": cat.fetched_at })); }
            println!("{} packs available{}", cat.entries.len(), cat.fetched_at.map(|g| format!(" (index generated {g})")).unwrap_or_default());
            for (url, err) in &cat.errors { eprintln!("warning: {url}: {err}"); }
            Ok(())
        }
    }
}

/// Lint one pack directory, or every pack under a checkout's `packs/`.
fn packs_lint(out: &Out, path: PathBuf) -> Result<()> {
    use cortex_core::marketplace as mk;
    let dirs: Vec<PathBuf> = if path.join("manifest.yaml").exists() { vec![path] }
        else if path.join("packs").is_dir() { let mut d: Vec<_> = std::fs::read_dir(path.join("packs"))?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect(); d.sort(); d }
        else { return Err(format!("{}: neither a pack (manifest.yaml) nor a marketplace checkout (packs/)", path.display()).into()) };
    let mut all = Vec::new();
    let mut errors = 0;
    for d in dirs {
        let id = d.file_name().unwrap().to_string_lossy().into_owned();
        let findings = match mk::load_dir(&d) { Ok(p) => mk::lint(&p), Err(e) => vec![mk::Finding { severity: mk::Severity::Error, file: None, message: e.to_string() }] };
        for f in &findings {
            if f.severity == mk::Severity::Error { errors += 1; }
            if !out.json { println!("{}: {}: {}{}", id, if f.severity == mk::Severity::Error { "error" } else { "warning" }, f.file.as_deref().map(|x| format!("{x}: ")).unwrap_or_default(), f.message); }
        }
        all.push(serde_json::json!({ "id": id, "findings": findings }));
    }
    if out.json { out.emit(&all)?; }
    else if errors == 0 { println!("ok"); }
    if errors > 0 { std::process::exit(1); }
    Ok(())
}

/// Regenerate a checkout's index.json — what the marketplace repo's CI runs.
fn packs_index(out: &Out, path: PathBuf, base: String) -> Result<()> {
    use cortex_core::marketplace as mk;
    let index = mk::generate_index(&path, &base)?;
    let dest = path.join("index.json");
    std::fs::write(&dest, serde_json::to_string_pretty(&index)?)?;
    if out.json { return out.emit(&index); }
    println!("{}: {} packs", dest.display(), index.packs.len());
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn tracker(v: &Vault, out: &Out, collection: Option<String>, range: Option<String>, at: Option<String>, view: Option<String>, log: Option<String>, date: Option<String>, off: bool) -> Result<()> {
    let Some(collection) = collection else {
        let all = v.trackers();
        if out.json { return out.emit(&all); }
        table(&["COLLECTION", "VIEW", "LOG"], all.iter().map(|t| vec![t.collection.clone(), t.view.clone(), t.log.clone()]).collect());
        if all.is_empty() { eprintln!("no tracker views — install the habit-tracker pack, or add `type: tracker` to a database's views"); }
        return Ok(());
    };
    if let Some(item) = log {
        let e = v.track(&collection, &item, date.as_deref(), Some(!off))?;
        if out.json { return out.emit(&e); }
        let streak = match (e.current_streak, e.streak_unit.as_str()) {
            (0, _) => String::new(),
            (n, "weeks") => format!(" ({n}-week streak)"),
            (n, _) => format!(" ({n}-day streak)"),
        };
        let week = if e.streak_unit == "weeks" { format!(" · {}/{} this week", e.week_done, e.target) } else { String::new() };
        println!("{} {} — {}{}{}", if e.done { "✓" } else { "✗" }, e.item, e.date, streak, week);
        return Ok(());
    }
    let r = v.tracker(&collection, view.as_deref(), range.as_deref(), at.as_deref())?;
    if out.json { return out.emit(&r); }
    print_tracker(&r);
    Ok(())
}

/// The grid as text: one row per item, a glyph per day, streak and week at the
/// right. Ranges wider than a month keep the numbers and drop the cells.
fn print_tracker(r: &cortex_core::tracker::TrackerResult) {
    use cortex_core::tracker::Cell;
    const DOW: [&str; 7] = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
    let glyph = |c: Cell| match c { Cell::Done => "●", Cell::Missed => "○", Cell::Pending => "◌", Cell::Free => "·", Cell::Off => "-", Cell::Future => " " };
    let name = |i: &cortex_core::tracker::TrackerItem| match &i.icon { Some(ic) => format!("{ic} {}", i.title), None => i.title.clone() };
    let width = r.items.iter().map(|i| name(i).chars().count()).max().unwrap_or(4).clamp(4, 28);
    let pad = |s: &str| { let n = s.chars().count(); if n >= width { s.chars().take(width).collect() } else { format!("{s}{}", " ".repeat(width - n)) } };
    let streak = |i: &cortex_core::tracker::TrackerItem| format!("{}{}", i.current_streak, if i.streak_unit == "weeks" { "w" } else { "d" });
    let show_cells = r.days.len() <= 31;

    println!("{} · {} → {}", r.range, r.start, r.end);
    if show_cells {
        let head: Vec<String> = r.days.iter().map(|d| {
            let day = chrono::NaiveDate::parse_from_str(&d.date, "%Y-%m-%d").ok();
            let label = if r.range == "week" {
                day.map(|x| { use chrono::Datelike; format!("{}{}", DOW[x.weekday().num_days_from_monday() as usize], if d.date == r.today { "*" } else { "" }) }).unwrap_or_default()
            } else {
                format!("{}{}", &d.date[8..], if d.date == r.today { "*" } else { "" })
            };
            format!("{label:<3}")
        }).collect();
        println!("{}  {}  streak  week", pad(""), head.join(""));
        for i in &r.items {
            let cells: String = i.cells.iter().map(|c| format!("{:<3}", glyph(*c))).collect();
            println!("{}  {}  {:<6}  {}/{}", pad(&name(i)), cells, streak(i), i.week_done, i.target);
        }
        let scores: String = r.days.iter().map(|d| format!("{:<3}", if d.expected > 0 { format!("{}", d.done) } else { String::new() })).collect();
        println!("{}  {}", pad("done"), scores);
    } else {
        println!("{}  {:>6}  {:>7}  {:>9}", pad(""), "streak", "longest", "done");
        for i in &r.items {
            println!("{}  {:>6}  {:>6}{}  {:>4}/{}", pad(&name(i)), streak(i), i.longest_streak, if i.streak_unit == "weeks" { "w" } else { "d" }, i.range_done, i.range_expected);
        }
    }
    let perfect = r.days.iter().filter(|d| d.perfect).count();
    match r.days.iter().find(|d| d.date == r.today) {
        Some(t) => println!("Today: {} of {}{}", t.done, t.expected, if t.perfect { " — perfect day" } else { "" }),
        None => println!("Perfect days: {perfect} of {}", r.days.iter().filter(|d| d.expected > 0).count()),
    }
}

// ── Output ──────────────────────────────────────────────────────────────────

/// "3 rows, 1 view, schemas tasks, projects" — what a property edit touched.
fn property_change(c: &cortex_core::schema::PropertyChange) -> String {
    let plural = |n: usize, w: &str| format!("{n} {w}{}", if n == 1 { "" } else { "s" });
    let mut parts = vec![plural(c.rows, "row"), plural(c.views, "view")];
    if !c.schemas.is_empty() { parts.push(format!("schemas {}", c.schemas.join(", "))); }
    parts.join(", ")
}

struct Out {
    json: bool,
}

impl Out {
    fn emit<T: serde::Serialize>(&self, value: &T) -> Result<()> {
        println!("{}", serde_json::to_string_pretty(value)?);
        Ok(())
    }

    /// The settings file as it is on disk (YAML), or JSON.
    fn settings(&self, s: &cortex_core::settings::Settings) -> Result<()> {
        if self.json { self.emit(s) } else { print!("{}", serde_yaml::to_string(s)?); Ok(()) }
    }

    /// The tag tree, indented by nesting; JSON keeps the tree.
    fn tags(&self, tags: &[cortex_core::tags::TagNode]) -> Result<()> {
        if self.json {
            return self.emit(&tags);
        }
        table(&["TAG", "NOTES"], cortex_core::tags::flatten(tags).iter().map(|t| vec![
            format!("{}{}", "  ".repeat(t.path.matches('/').count()), t.name), t.count.to_string(),
        ]).collect());
        Ok(())
    }

    fn notes(&self, notes: &[NoteEntry]) -> Result<()> {
        if self.json {
            return self.emit(&notes);
        }
        table(&["PATH", "TITLE", "TYPE", "TAGS"], notes.iter().map(|n| vec![
            n.path.clone(), n.title.clone(), n.note_type.clone().unwrap_or_default(), n.tags.join(","),
        ]).collect());
        Ok(())
    }

    /// Backlinks or mentions: the note table plus the first line the link
    /// (or mention) is on, `<mark>` tags stripped for the terminal (JSON
    /// keeps every context line, marks included).
    fn backlinks(&self, links: &[Backlink]) -> Result<()> {
        if self.json {
            return self.emit(&links);
        }
        table(&["PATH", "TITLE", "TYPE", "CONTEXT"], links.iter().map(|b| vec![
            b.entry.path.clone(), b.entry.title.clone(), b.entry.note_type.clone().unwrap_or_default(),
            b.contexts.first().map(|c| c.replace("<mark>", "").replace("</mark>", "")).unwrap_or_default(),
        ]).collect());
        Ok(())
    }

    /// Search results: the note table plus the matched excerpt, `<mark>`
    /// tags stripped for the terminal (JSON keeps them).
    fn hits(&self, hits: &[SearchHit]) -> Result<()> {
        if self.json {
            return self.emit(&hits);
        }
        table(&["PATH", "TITLE", "TYPE", "TAGS", "MATCH"], hits.iter().map(|h| vec![
            h.entry.path.clone(), h.entry.title.clone(), h.entry.note_type.clone().unwrap_or_default(),
            h.entry.tags.join(","), h.snippet.replace("<mark>", "").replace("</mark>", ""),
        ]).collect());
        Ok(())
    }
}

/// A YAML value on one line, as it would look in the file (`''`, `30`, `{}`).
fn yaml_scalar(v: &serde_yaml::Value) -> String {
    match v {
        serde_yaml::Value::String(s) if s.is_empty() => "''".into(),
        serde_yaml::Value::String(s) => s.clone(),
        serde_yaml::Value::Mapping(m) if m.is_empty() => "{}".into(),
        other => serde_yaml::to_string(other).unwrap_or_default().trim_end().to_string(),
    }
}

fn read_stdin() -> Result<String> {
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s)?;
    Ok(s)
}

/// `12` / `3.5` — an integer plainly, anything else to one decimal.
fn num_text(n: f64) -> String {
    if !n.is_finite() { return "—".into(); }
    if n.fract() == 0.0 { format!("{}", n as i64) } else { format!("{n:.1}") }
}

/// The function a resolved table's `summary` was asked for on a column — the
/// engine keeps only values, so read it back from the spec the CLI knows: the
/// column's presence in the summary map.
fn t_summary_func<'a>(t: &'a cortex_core::data::ResolvedTable, key: &str) -> Option<&'a str> {
    t.summary_functions.get(key).map(String::as_str)
}

/// A stat tile's value as text, in its format: `◑ 64%` for a ring, `1,200` grouped, `—` for none.
fn stat_text(s: &cortex_core::data::Stat) -> String {
    let Some(n) = s.value else { return s.text.clone() };
    match s.format.as_deref() {
        Some("ring") => format!("{} {}%", cortex_core::data::ring_glyph(n), num_text(n)),
        Some("progress") | Some("percent") => format!("{}%", num_text(n)),
        _ => num_text(n),
    }
}

/// A cell as the terminal shows it: a ring as its glyph and share, else the raw text.
fn cell_text(v: &serde_json::Value, c: &cortex_core::data::ResolvedColumn) -> String {
    if let (Some("ring"), Some(n)) = (c.schema.as_ref().and_then(|s| s.format.as_deref()), v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))) {
        let pct = cortex_core::data::percent_of(n, c.schema.as_ref());
        return format!("{} {}%", cortex_core::data::ring_glyph(pct), num_text(pct));
    }
    json_text(v)
}

fn json_text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(t) => t.clone(),
        serde_json::Value::Number(n) => match n.as_f64() { Some(f) if f.fract() == 0.0 => format!("{}", f as i64), Some(f) => f.to_string(), None => n.to_string() },
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Array(items) => items.iter().map(json_text).collect::<Vec<_>>().join(", "),
        // A date range: `start → end`, or the one day.
        serde_json::Value::Object(o) if o.get("start").and_then(|s| s.as_str()).is_some() => {
            let start = o["start"].as_str().unwrap_or("");
            match o.get("end").and_then(|e| e.as_str()).filter(|e| !e.is_empty() && *e != start) {
                Some(end) => format!("{start} → {end}"),
                None => start.to_string(),
            }
        }
        other => other.to_string(),
    }
}

/// Aligned columns for terminals; the last column is never padded.
fn table(headers: &[&str], rows: Vec<Vec<String>>) {
    if rows.is_empty() {
        eprintln!("(none)");
        return;
    }
    let n = headers.len();
    let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count()).collect();
    for r in &rows {
        for (i, c) in r.iter().enumerate().take(n) {
            widths[i] = widths[i].max(c.chars().count());
        }
    }
    let line = |cells: Vec<&str>| {
        let mut out = String::new();
        for (i, c) in cells.iter().enumerate() {
            if i + 1 == n {
                out.push_str(c);
            } else {
                out.push_str(&format!("{:<w$}  ", c, w = widths[i]));
            }
        }
        println!("{}", out.trim_end());
    };
    line(headers.to_vec());
    for r in &rows {
        line(r.iter().map(String::as_str).collect());
    }
}
