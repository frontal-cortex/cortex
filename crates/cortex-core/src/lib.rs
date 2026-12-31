//! cortex-core — everything that understands a vault, with no UI attached.
//!
//! A vault is a directory of Markdown notes with YAML frontmatter that is also
//! a git repository. This crate owns that model: parsing and serialising notes
//! (`note`), the rebuildable SQLite index (`db`, `index`) and its query
//! operators (`search`), backlinks in context and unlinked mentions (`backlinks`), collections and
//! views over frontmatter (`data`, `schema`), what agents are told about a collection (`guide`), the team roster (`members`),
//! comment sidecars (`comments`),
//! settings (`settings`), tags (`tags`), git operations (`git`) and their remote/merge backends (`remote`), importers (`import`), vault discovery (`vault`),
//! link previews and web embeds for the editor's bookmark and embed blocks (`preview`, `embed`),
//! disposable UI memory in `.brain/` (`ui_state`),
//! and which agent CLIs are installed (`agents`). The Tauri app and the `cortex` CLI are both thin layers over it,
//! so an agent driving the CLI sees exactly the semantics the user sees.

pub mod agents;
pub mod comments;
pub mod assets;
pub mod backlinks;
pub mod calendar;
pub mod data;
pub mod db;
pub mod embed;
pub mod error;
pub mod formula;
pub mod git;
pub mod guide;
pub mod import;
pub mod index;
pub mod intelligence;
pub mod marketplace;
pub mod members;
pub mod note;
pub mod placeholders;
pub mod preview;
pub mod publish;
pub mod recurrence;
pub mod remote;
pub mod rename;
pub mod schema;
pub mod search;
pub mod settings;
pub mod tags;
pub mod template;
pub mod tracker;
pub mod trash;
pub mod ui_state;
pub mod vault;
