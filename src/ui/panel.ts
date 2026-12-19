// The right-sidebar panel: the to-dos on top, notes below.
import { startApp } from './app'
import { startNotes } from './notes'

startApp('panel', startNotes())
