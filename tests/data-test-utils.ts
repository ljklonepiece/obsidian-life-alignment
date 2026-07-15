import type {
  VaultAdapterLike,
  VaultDirectoryListing
} from "../src/data/vault-adapter";

export class MemoryVaultAdapter implements VaultAdapterLike {
  public readonly files = new Map<string, string>();
  public readonly folders = new Set<string>();
  public readonly appendCalls: string[] = [];
  public readonly writeCalls: string[] = [];

  public async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.folders.has(path);
  }

  public async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) {
      throw new Error(`Missing file: ${path}`);
    }
    return value;
  }

  public async write(path: string, data: string): Promise<void> {
    this.files.set(path, data);
    this.writeCalls.push(path);
  }

  public async append(path: string, data: string): Promise<void> {
    const current = this.files.get(path);
    if (current === undefined) {
      throw new Error(`Cannot append missing file: ${path}`);
    }
    this.files.set(path, `${current}${data}`);
    this.appendCalls.push(path);
  }

  public async mkdir(path: string): Promise<void> {
    this.folders.add(path);
  }

  public async list(path: string): Promise<VaultDirectoryListing> {
    const prefix = path.length === 0 ? "" : `${path}/`;
    const files = [...this.files.keys()].filter((candidate) => {
      if (!candidate.startsWith(prefix)) {
        return false;
      }
      return !candidate.slice(prefix.length).includes("/");
    });
    const folders = [...this.folders].filter((candidate) => {
      if (!candidate.startsWith(prefix)) {
        return false;
      }
      return !candidate.slice(prefix.length).includes("/");
    });
    return { files, folders };
  }

  public seedFile(path: string, data: string): void {
    const parts = path.split("/");
    parts.pop();
    let folder = "";
    for (const part of parts) {
      folder = folder.length === 0 ? part : `${folder}/${part}`;
      this.folders.add(folder);
    }
    this.files.set(path, data);
  }
}
