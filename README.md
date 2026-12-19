# Private Todo

Private copy of [Todo Kanso](https://github.com/0xskars/todo-kanso) 0.5.2 by 0xskars (MIT, see LICENSE).

- The update check is removed: the plugin makes no request to the internet. With sync on, it talks only to your other computer, through Orca's own pairing.
- To-dos live in this plugin's own Orca storage. One computer (the hub) keeps the list; another can join it: `orca plugin dev request local.todo-private sync.connect --data '{"environment":"linux","label":"Linux"}'`, and `sync.disconnect` leaves. See `src/sync.ts`.
- Connecting a project folder writes to-dos as `.md` files into that repo: do not commit them if they are private.
- Start / Send to agent passes the to-do's text to that agent.
- Version 1.1.0: dark mode follows Orca's active theme through `--orca-*` variables; Geist (OFL, `src/ui/fonts`) is Orca's own file with Cyrillic; reworked board cards.
