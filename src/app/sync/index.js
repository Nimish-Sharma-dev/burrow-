import { store } from '../vault/store.js';
import { SyncEngine } from './engine.js';

// One engine for the app. The vault view and the Connect page both use it.
export const sync = new SyncEngine(store);
