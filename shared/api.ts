/** Wire format between the client and the Worker. Every `data` string is ciphertext. */

export interface KdfParams {
  alg: 'argon2id';
  /** base64url salt */
  salt: string;
  /** memory in KiB */
  m: number;
  /** iterations */
  t: number;
  p: number;
}

/** Raised when the apps need something from the server that older servers don't have. Settings then offers to update the server. */
export const SERVER_REVISION = 1;

/** `version` says which release the server and the web version are. Servers from before 1.4 leave it out. */
export type StatusResponse = { server?: number; version?: string } & (
  | { initialized: false }
  | { initialized: true; vaultId: string; kdf: KdfParams });

export interface SetupRequest {
  setupToken: string;
  kdf: KdfParams;
  auth: string;
  wrappedKey: string;
  recoveryAuth: string;
  recoveryWrappedKey: string;
}

export interface SessionResponse {
  token: string;
  expiresAt: number;
  vaultId: string;
  /** Wrapped by the password key on login, or by the recovery key on recovery. */
  wrappedKey: string;
}

export interface PasswordRequest {
  /** Proof of the current password or of the recovery key. */
  proof: { auth: string } | { recoveryAuth: string };
  kdf: KdfParams;
  auth: string;
  wrappedKey: string;
}

export interface RecoveryKeyRequest {
  proof: { auth: string };
  recoveryAuth: string;
  recoveryWrappedKey: string;
}

export interface ItemRow {
  id: string;
  rev: number;
  blob: number | null;
  trashedAt: number | null;
  deleted: boolean;
  data: string;
}

export interface ChangesResponse {
  items: ItemRow[];
  cursor: number;
  more: boolean;
}

export interface ItemOp {
  id: string;
  /** Revision this edit was based on; 0 creates the item. */
  base: number;
  data: string;
  trashedAt: number | null;
  blob: number | null;
}

export type ItemResult =
  | { id: string; ok: true; rev: number }
  | { id: string; ok: false; current: ItemRow | null };

export interface BlobTicket {
  blob: number;
  shard: number;
}

export interface StorageResponse {
  main: { bytes: number };
  shards: { n: number; bytes: number; reserved: number; files: number }[];
}
