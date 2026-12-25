export interface StoredObject {
  readonly data: Uint8Array;
  readonly contentType: string;
  readonly etag?: string;
}

export interface StorageAdapter {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  head(key: string): Promise<{ readonly bytes: number; readonly contentType?: string } | null>;
  delete(key: string): Promise<void>;
  getPublicUrl?(key: string): string;
}
