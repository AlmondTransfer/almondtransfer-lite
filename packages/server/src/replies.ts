// What each API call answers with, for the app and the tests. Binary values are base64url text.

/** POST /api/requests */
export interface RequestCreated {
  requestId: string;
  expiresAt: number;
}

/** GET /api/requests/:id */
export interface RequestForSender {
  format: 1;
  recipient: string;
  sealedNote: string;
  expiresAt: number;
  open: boolean;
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
  files: {
    fileId: string;
    /** Files sent together share it. */
    deliveryId: string;
    arrivedAt: number;
    /** When the file is deleted. */
    expiresAt: number;
    bodySize: number;
    card: string;
    downloadsLeft: number;
  }[];
}

/** POST /api/files/:id/download */
export interface DownloadIssued {
  url: string;
  bodySize: number;
  downloadsLeft: number;
}

/** complete, abort, close, delete and remove */
export interface Done {
  ok: true;
}

/** Any refusal or failure. The app turns the code into a sentence. */
export interface Refused {
  error: string;
}
