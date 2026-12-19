// The board tab, also the panel's large view: the board, or the list. Its file stays empty; to-dos live in plugin storage.
import { startApp } from './app'

startApp('board')
// Orca marks an editor loaded once it reads its document; the content is unused.
void orca.document?.get().catch(() => undefined)
