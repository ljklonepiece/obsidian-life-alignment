import type {
  AlignmentBucket,
  AlignmentProfile,
  BucketKind,
  TargetKind
} from "../core/types";
import {
  normalizeVaultPath,
  writeVaultFile,
  type VaultAdapterLike
} from "./vault-adapter";

export const PROFILE_DOCUMENT_SCHEMA_VERSION = 1 as const;

export interface ProfileDocument {
  schemaVersion: typeof PROFILE_DOCUMENT_SCHEMA_VERSION;
  updatedAt: string;
  profiles: AlignmentProfile[];
}

export type ProfileDiagnosticKind =
  | "malformed_json"
  | "invalid_document"
  | "unsupported_schema";

export interface ProfileDiagnostic {
  kind: ProfileDiagnosticKind;
  path: string;
  message: string;
  rawContent: string;
  schemaVersion?: number;
}

export interface ProfileLoadResult {
  document: ProfileDocument;
  diagnostic?: ProfileDiagnostic;
  exists: boolean;
}

export interface ProfileStoreConfig {
  profilesPath: string;
  now?: () => Date;
}

export class ProfileStore {
  private readonly profilesPath: string;
  private readonly now: () => Date;
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(
    private readonly adapter: VaultAdapterLike,
    config: ProfileStoreConfig
  ) {
    this.profilesPath = normalizeVaultPath(config.profilesPath);
    this.now = config.now ?? (() => new Date());
    if (this.profilesPath.length === 0) {
      throw new Error("profilesPath is required");
    }
  }

  public async load(): Promise<ProfileLoadResult> {
    await this.writeQueue;
    return this.loadWithoutWaiting();
  }

  private async loadWithoutWaiting(): Promise<ProfileLoadResult> {
    if (!(await this.adapter.exists(this.profilesPath))) {
      return {
        document: this.emptyDocument(),
        exists: false
      };
    }

    const rawContent = await this.adapter.read(this.profilesPath);
    let value: unknown;
    try {
      value = JSON.parse(rawContent) as unknown;
    } catch (error: unknown) {
      return {
        document: this.emptyDocument(),
        exists: true,
        diagnostic: {
          kind: "malformed_json",
          path: this.profilesPath,
          message: errorMessage(error),
          rawContent
        }
      };
    }

    if (!isRecord(value)) {
      return this.invalidResult(
        "invalid_document",
        "Profile storage must contain a JSON object",
        rawContent
      );
    }
    if (value.schemaVersion !== PROFILE_DOCUMENT_SCHEMA_VERSION) {
      const result = this.invalidResult(
        "unsupported_schema",
        `Unsupported profile schema ${String(value.schemaVersion)}; current schema is ${PROFILE_DOCUMENT_SCHEMA_VERSION}`,
        rawContent
      );
      if (typeof value.schemaVersion === "number" && result.diagnostic !== undefined) {
        result.diagnostic = {
          ...result.diagnostic,
          schemaVersion: value.schemaVersion
        };
      }
      return result;
    }

    const validationMessage = validateProfileDocument(value);
    if (validationMessage !== undefined) {
      return this.invalidResult("invalid_document", validationMessage, rawContent);
    }

    return {
      document: value as unknown as ProfileDocument,
      exists: true
    };
  }

  public save(profiles: readonly AlignmentProfile[]): Promise<ProfileDocument> {
    const document = this.createDocument(profiles);
    return this.enqueueWrite(async () => {
      await this.writeDocument(document);
      return document;
    });
  }

  /** Adds a new effective-dated profile without rewriting an older profile. */
  public add(profile: AlignmentProfile): Promise<ProfileDocument> {
    return this.enqueueWrite(async () => {
      const loaded = await this.loadWithoutWaiting();
      if (loaded.diagnostic !== undefined) {
        throw new Error(
          `Cannot add a profile while ${this.profilesPath} is invalid: ${loaded.diagnostic.message}`
        );
      }
      if (loaded.document.profiles.some(({ id }) => id === profile.id)) {
        throw new Error(`Profile id already exists: ${profile.id}`);
      }
      const document = this.createDocument([...loaded.document.profiles, profile]);
      await this.writeDocument(document);
      return document;
    });
  }

  private createDocument(profiles: readonly AlignmentProfile[]): ProfileDocument {
    const copiedProfiles = profiles.map(copyProfile);
    const duplicateId = findDuplicate(copiedProfiles.map(({ id }) => id));
    if (duplicateId !== undefined) {
      throw new Error(`Duplicate profile id: ${duplicateId}`);
    }

    const document: ProfileDocument = {
      schemaVersion: PROFILE_DOCUMENT_SCHEMA_VERSION,
      updatedAt: this.now().toISOString(),
      profiles: copiedProfiles.sort(compareProfiles)
    };
    const validationMessage = validateProfileDocument(
      document as unknown as Readonly<Record<string, unknown>>
    );
    if (validationMessage !== undefined) {
      throw new Error(`Cannot save profiles: ${validationMessage}`);
    }
    return document;
  }

  private async writeDocument(document: ProfileDocument): Promise<void> {
    await writeVaultFile(
      this.adapter,
      this.profilesPath,
      `${JSON.stringify(document, undefined, 2)}\n`
    );
  }

  private invalidResult(
    kind: ProfileDiagnosticKind,
    message: string,
    rawContent: string
  ): ProfileLoadResult {
    return {
      document: this.emptyDocument(),
      exists: true,
      diagnostic: {
        kind,
        path: this.profilesPath,
        message,
        rawContent
      }
    };
  }

  private emptyDocument(): ProfileDocument {
    return {
      schemaVersion: PROFILE_DOCUMENT_SCHEMA_VERSION,
      updatedAt: this.now().toISOString(),
      profiles: []
    };
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation, operation);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}

export function selectEffectiveProfile(
  profiles: readonly AlignmentProfile[],
  instant: string | Date
): AlignmentProfile | undefined {
  const timestamp = instant instanceof Date ? instant.getTime() : Date.parse(instant);
  if (Number.isNaN(timestamp)) {
    throw new Error(`Invalid profile selection instant: ${String(instant)}`);
  }

  return profiles
    .filter((profile) => Date.parse(profile.effectiveFrom) <= timestamp)
    .sort(compareProfiles)
    .at(-1);
}

function validateProfileDocument(
  value: Readonly<Record<string, unknown>>
): string | undefined {
  if (value.schemaVersion !== PROFILE_DOCUMENT_SCHEMA_VERSION) {
    return `schemaVersion must equal ${PROFILE_DOCUMENT_SCHEMA_VERSION}`;
  }
  if (typeof value.updatedAt !== "string" || !isIsoTimestamp(value.updatedAt)) {
    return "updatedAt must be a valid ISO timestamp";
  }
  if (!Array.isArray(value.profiles)) {
    return "profiles must be an array";
  }

  const profileIds = new Set<string>();
  for (const profile of value.profiles) {
    const message = validateProfile(profile);
    if (message !== undefined) {
      return message;
    }
    const id = (profile as AlignmentProfile).id;
    if (profileIds.has(id)) {
      return `Duplicate profile id: ${id}`;
    }
    profileIds.add(id);
  }
  return undefined;
}

function validateProfile(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return "Each profile must be a JSON object";
  }
  for (const key of ["id", "label", "effectiveFrom"] as const) {
    if (typeof value[key] !== "string" || value[key].length === 0) {
      return `Profile ${key} must be a non-empty string`;
    }
  }
  if (!isDateOrIsoTimestamp(value.effectiveFrom as string)) {
    return `Profile ${String(value.id)} has an invalid effectiveFrom timestamp`;
  }
  if (!Array.isArray(value.buckets)) {
    return `Profile ${String(value.id)} buckets must be an array`;
  }
  const bucketIds = new Set<string>();
  for (const bucket of value.buckets) {
    const message = validateBucket(bucket);
    if (message !== undefined) {
      return `Profile ${String(value.id)}: ${message}`;
    }
    const id = (bucket as AlignmentBucket).id;
    if (bucketIds.has(id)) {
      return `Profile ${String(value.id)} has duplicate bucket id ${id}`;
    }
    bucketIds.add(id);
  }

  if (value.source !== undefined) {
    if (!isRecord(value.source) || typeof value.source.notePath !== "string") {
      return `Profile ${String(value.id)} source.notePath must be a string`;
    }
  }
  return undefined;
}

function validateBucket(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return "Each bucket must be a JSON object";
  }
  for (const key of ["id", "label"] as const) {
    if (typeof value[key] !== "string" || value[key].length === 0) {
      return `Bucket ${key} must be a non-empty string`;
    }
  }
  if (!isBucketKind(value.kind)) {
    return `Bucket ${String(value.id)} has invalid kind ${String(value.kind)}`;
  }
  if (typeof value.priority !== "boolean" || typeof value.active !== "boolean") {
    return `Bucket ${String(value.id)} priority and active must be boolean`;
  }
  if (value.targetKind !== undefined && !isTargetKind(value.targetKind)) {
    return `Bucket ${String(value.id)} has invalid targetKind`;
  }
  if (
    value.weeklyTargetMinutes !== undefined &&
    (!Number.isFinite(value.weeklyTargetMinutes) ||
      (value.weeklyTargetMinutes as number) < 0)
  ) {
    return `Bucket ${String(value.id)} weeklyTargetMinutes must be non-negative`;
  }
  return undefined;
}

function copyProfile(profile: AlignmentProfile): AlignmentProfile {
  return {
    ...profile,
    source: profile.source === undefined ? undefined : { ...profile.source },
    buckets: profile.buckets.map((bucket) => ({ ...bucket }))
  };
}

function compareProfiles(left: AlignmentProfile, right: AlignmentProfile): number {
  return (
    Date.parse(left.effectiveFrom) - Date.parse(right.effectiveFrom) ||
    left.id.localeCompare(right.id)
  );
}

function findDuplicate(values: readonly string[]): string | undefined {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBucketKind(value: unknown): value is BucketKind {
  return value === "red_dot" || value === "foundation" || value === "other";
}

function isTargetKind(value: unknown): value is TargetKind {
  return value === "minimum" || value === "maximum";
}

function isIsoTimestamp(value: string): boolean {
  return /T/u.test(value) && !Number.isNaN(Date.parse(value));
}

function isDateOrIsoTimestamp(value: string): boolean {
  if (isIsoTimestamp(value)) {
    return true;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
