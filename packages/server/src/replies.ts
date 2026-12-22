// What each API call answers with, for the app and the tests. Binary values are base64url text.

/** POST /api/requests and /api/shares */
export interface RequestCreated {
  requestId: string;
  expiresAt: number;
  /** True if its owner can ask for an email when files arrive (D75). */
  emails: boolean;
}

/** POST /api/requests/:id/email */
export interface EmailAsked {
  /** The address was confirmed before, so no email was sent. */
  confirmed: boolean;
}

/** POST /api/requests/:id/finish */
export interface ShareFinished {
  /** When its link stops and its files are deleted. */
  expiresAt: number;
}

/** GET /api/requests/:id */
export interface RequestForSender {
  format: 1;
  recipient: string;
  sealedNote: string;
  expiresAt: number;
  open: boolean;
  /** True for a share: its link opens files and takes none (D71). */
  share: boolean;
  limits: { maxBytes: number; maxFiles: number; downloadsPerFile: number };
  filesLeft: number;
  bytesLeft: number;
}

/** POST /api/requests/:id/files */
export interface FileStarted {
  fileId: string;
  uploadToken: string;
  partSize: number;
  partCount: number;
  bodySize: number;
  /** The most part URLs one call to /parts returns. */
  partUrlsPerCall: number;
  /** How long a part URL works, at most, in seconds. */
  partUrlSeconds: number;
}

/** POST /api/files/:id/parts */
export interface PartUrls {
  urls: string[];
}

/** POST /api/requests/:id/list */
export interface FileList {
  expiresAt: number;
  closed: boolean;
  /** True for a share (D71). */
  share: boolean;
  files: {
    fileId: string;
    /** Files sent together share it. */
    deliveryId: string;
    arrivedAt: number;
    /** When the file is deleted. */
    expiresAt: number;
    bodySize: number;
    card: string;
    /** Downloads issued so far. */
    downloads: number;
    /** null: no limit. */
    downloadsLeft: number | null;
  }[];
}

/** POST /api/files/:id/download */
export interface DownloadIssued {
  url: string;
  bodySize: number;
  /** null: no limit. */
  downloadsLeft: number | null;
}

/** complete, abort, close, delete, remove, report and email/answer */
export interface Done {
  ok: true;
}

/** Any refusal or failure. The app turns the code into a sentence. */
export interface Refused {
  error: string;
}
