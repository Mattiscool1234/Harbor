import type { PlatformId } from "./types";

/** Encrypted platform session plus the labels the screen can show without decrypting. */
export interface VaultBox {
  id: string;
  platform: PlatformId | string;
  name?: string;
  status: "active" | "expired";
  selected: boolean;
  box: string;
}

export interface VaultDelta {
  upsert?: VaultBox[];
  remove?: string[];
}
