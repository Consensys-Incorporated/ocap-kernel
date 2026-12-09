import type { Guarded } from '@endo/exo';
import {
  array,
  enums,
  exactOptional,
  nonempty,
  object,
  string,
} from '@metamask/superstruct';
import type { Infer } from '@metamask/superstruct';
import type { readFile, access } from 'node:fs/promises';

// An absolute path, as in `['srv', 'data', 'x']`.
export type PathSegments = string[];

// Throws if the segments argument violates expectations.
export type SegmentsCaveat = (segments: PathSegments) => void | Promise<void>;

export type ReadFile = typeof readFile;
export type Access = typeof access;
export type WriteFile = (
  path: string,
  data: string,
  encoding: BufferEncoding,
) => Promise<void>;
export type Readdir = (path: string) => Promise<DirEntry[]>;

// An entry of a directory listing.
export type DirEntry = {
  name: string;
  kind: 'file' | 'directory' | 'other';
};

export const fsMethodNames = [
  'readFile',
  'access',
  'writeFile',
  'readdir',
] as const;

export type FsMethodName = (typeof fsMethodNames)[number];

export const fsConfigStruct = object({
  root: nonempty(array(string())),
  methods: exactOptional(array(enums(fsMethodNames))),
});

// Aliased so that declaration emit has a name for it; the structural type
// resolves into a hoisted `@metamask/superstruct` and is not portable.
export type FsConfigStruct = typeof fsConfigStruct;

export type FsConfig = Infer<typeof fsConfigStruct>;

export type FsMethods = {
  readFile: (
    segments: PathSegments,
    encoding: BufferEncoding,
  ) => Promise<string>;
  access: (
    segments: PathSegments,
    mode?: Parameters<Access>[1],
  ) => ReturnType<Access>;
  writeFile: (
    segments: PathSegments,
    data: string,
    encoding: BufferEncoding,
  ) => Promise<void>;
  readdir: (segments: PathSegments) => Promise<DirEntry[]>;
};

export type FsCapability = Guarded<Partial<FsMethods>>;
