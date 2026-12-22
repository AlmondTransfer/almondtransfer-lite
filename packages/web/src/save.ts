// Saves a download to disk as it is decrypted, never holding the whole file (L4; BROWSERS.md). Where the
// browser can ask where to save (Chromium), the bytes go straight to that file. Elsewhere they go to the
// browser's own disk storage (OPFS) and are then handed to the browser's downloads from disk. A failure
// discards everything written (FORMAT.md section 4).
import { ClientError } from "@almondtransfer-lite/client";
import { icons } from "./dom.ts";

const MiB = 1024 * 1024;
const FOLDER = "saving";
/** A file left in the browser's storage by a save this long ago is no longer being handed over. */
const STALE = 60 * 60 * 1000;

interface Picker {
  showSaveFilePicker?: (options: {
    suggestedName: string;
  }) => Promise<FileSystemFileHandle>;
}

export interface Saving {
  /** Writes the stream, then hands the file over. Rejects with "no-storage", or as the stream does. */
  save(stream: ReadableStream<Uint8Array>): Promise<void>;
  /** A link that saves the file again. Safari may ignore a download that no one tapped. */
  link?: HTMLAnchorElement;
}

/**
 * Starts saving `name`. Call it first thing in the click handler: the save dialog needs the click.
 * `size` is how many bytes will be written, for the space check.
 */
export async function startSaving(name: string, size: number): Promise<Saving> {
  const picker = (window as Picker).showSaveFilePicker;
  if (picker) {
    let handle: FileSystemFileHandle;
    try {
      handle = await picker({ suggestedName: name });
    } catch (error) {
      throw new ClientError(
        error instanceof DOMException && error.name === "AbortError"
          ? "cancelled"
          : "cannot-save",
      );
    }
    return {
      async save(stream) {
        let writable: FileSystemWritableFileStream;
        try {
          writable = await handle.createWritable();
        } catch {
          await stream.cancel(); // or the download would go on, unread
          throw new ClientError("cannot-save");
        }
        // pipeTo closes the file on success; on any error it aborts it, which keeps nothing.
        await stream.pipeTo(writable);
      },
    };
  }
  return savingThroughStorage(name, size);
}

async function savingThroughStorage(
  name: string,
  size: number,
): Promise<Saving> {
  // Safari before 26 cannot write to its storage from a page: saying so beats failing after the download.
  if (
    typeof FileSystemFileHandle === "undefined" ||
    !("createWritable" in FileSystemFileHandle.prototype)
  )
    throw new ClientError("update-browser");
  // Storage first: Safari's private windows refuse it whatever the size, and should say so (D62).
  let folder: FileSystemDirectoryHandle;
  try {
    folder = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle(FOLDER, {
      create: true,
    });
  } catch {
    throw new ClientError("no-storage");
  }
  let room: number;
  try {
    const { quota = 0, usage = 0 } = await navigator.storage.estimate();
    room = quota - usage;
  } catch {
    throw new ClientError("cannot-save");
  }
  if (room < size + 16 * MiB) throw new ClientError("no-space");
  const temp = `${String(Date.now())}-${crypto.randomUUID()}`;
  const link = document.createElement("a");
  link.download = name;
  link.className = "btn-main is-sm";
  link.append("Save file", icons.download());
  return {
    link,
    async save(stream) {
      let file: FileSystemFileHandle;
      let writable: FileSystemWritableFileStream;
      try {
        file = await folder.getFileHandle(temp, { create: true });
        writable = await file.createWritable();
      } catch {
        await stream.cancel();
        throw new ClientError("no-storage");
      }
      try {
        await stream.pipeTo(writable);
      } catch (error) {
        await folder.removeEntry(temp).catch(() => undefined);
        throw error;
      }
      // A disk-backed file: the browser copies it to its downloads without reading it into memory.
      link.href = URL.createObjectURL(await file.getFile());
      document.body.append(link);
      link.click();
      link.remove();
    },
  };
}

/** Removes what earlier saves left in the browser's storage. */
export async function clearOldSaves(now = Date.now()): Promise<void> {
  try {
    const folder = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle(FOLDER);
    const old: string[] = [];
    for await (const key of folder.keys())
      if (now - Number(key.split("-")[0]) > STALE) old.push(key);
    for (const key of old) await folder.removeEntry(key);
  } catch {
    // Nothing saved yet, or no storage: nothing to clear.
  }
}
