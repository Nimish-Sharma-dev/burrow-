import { invoke } from '@tauri-apps/api/core';

// Thin wrappers over the Rust commands. `root` is always the vault folder.
export const api = {
  defaultPath: () => invoke('vault_default_path'),
  open: (root) => invoke('vault_open', { root }),
  list: (root) => invoke('vault_list', { root }),
  read: (root, rel) => invoke('vault_read', { root, rel }),
  write: (root, rel, content) => invoke('vault_write', { root, rel, content }),
  dataUrl: (root, rel) => invoke('vault_read_data_url', { root, rel }),
  writeBinary: (root, rel, dataBase64, overwrite = false) => invoke('vault_write_binary', { root, rel, dataBase64, overwrite }),
  mkdir: (root, rel) => invoke('vault_mkdir', { root, rel }),
  rename: (root, from, to) => invoke('vault_rename', { root, from, to }),
  trash: (root, rel) => invoke('vault_trash', { root, rel }),
  trashPurge: (root, days) => invoke('vault_trash_purge', { root, days }),
  backupWrite: (root, name, dataBase64) => invoke('backup_write', { root, name, dataBase64 }),
  backupFolder: (root) => invoke('backup_open_folder', { root }),
  historySave: (root, rel, content) => invoke('vault_history_save', { root, rel, content }),
  historyList: (root, rel) => invoke('vault_history_list', { root, rel }),
  historyRead: (root, rel, id) => invoke('vault_history_read', { root, rel, id }),
  openPath: (root, rel) => invoke('vault_open_path', { root, rel }),
  reveal: (root, rel) => invoke('vault_reveal', { root, rel }),
  openUrl: (url) => invoke('open_url', { url }),
};
