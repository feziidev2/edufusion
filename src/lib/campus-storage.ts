import "server-only";
import { cp, mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SessionUser } from "@/lib/session";
import { getCampusAccess } from "@/lib/campus-access";
import { campusFromCookie } from "@/lib/campus-scope";

/**
 * Per-campus file storage.
 *
 * The database stays one shared \`schoollms\` schema, but every uploaded file
 * belongs to a campus folder:
 *
 *   uploads/<Campus Name>/lms-assets/<file>
 *   uploads/<Campus Name>/behavior-evidence/<file>
 *   uploads/<Campus Name>/staff-documents/<staffId>/<file>
 *   uploads/<Campus Name>/live-recordings/<file>
 *   uploads/<Campus Name>/student-card-designs/<file>
 *
 * Older files may still sit under \`storage/<category>\`; readers fall back to
 * that location so nothing breaks during/after the migration.
 */

const UPLOADS_FOLDER = "uploads";
const LEGACY_FOLDER = "storage";
const FALLBACK_CAMPUS = "All Campuses";

export const uploadsRoot = () => path.join(process.cwd(), UPLOADS_FOLDER);
export const legacyStorageRoot = () => path.join(process.cwd(), LEGACY_FOLDER);

/** One safe path segment: blocks separators, traversal and Windows-invalid characters. */
export function safeSegment(value: unknown): string {
  return String(value ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
}

/** Folder name for a campus, kept as close to the campus name as the filesystem allows. */
export function campusFolderName(campusName: unknown): string {
  const name = safeSegment(campusName);
  if (!name || name === "." || name === "..") return FALLBACK_CAMPUS;
  return name;
}

export function campusUploadRoot(campusName: string): string {
  return path.join(uploadsRoot(), campusFolderName(campusName));
}

export function campusUploadDir(campusName: string, ...segments: Array<string | number>): string {
  const safe = segments.map((segment) => safeSegment(segment)).filter(Boolean);
  return path.join(campusUploadRoot(campusName), ...safe);
}

export function legacyStorageDir(...segments: Array<string | number>): string {
  return path.join(legacyStorageRoot(), ...segments.map((segment) => safeSegment(segment)).filter(Boolean));
}

export async function ensureCampusUploadFolder(campusName: string): Promise<string> {
  const root = campusUploadRoot(campusName);
  await mkdir(root, { recursive: true });
  return root;
}

export async function writeCampusFile(
  campusName: string,
  segments: string[],
  filename: string,
  data: Uint8Array | Buffer | string,
  options?: { flag?: string },
): Promise<string> {
  const directory = campusUploadDir(campusName, ...segments);
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, safeSegment(filename));
  await writeFile(filePath, data, options);
  return filePath;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

/**
 * Finds a stored file. Looks in the preferred campus folder first, then in
 * every campus folder, then in the legacy \`storage\` tree. Filenames are
 * UUID-based, so a match is unique; access checks stay with the API route.
 */
export async function findStoredFile(
  categorySegments: string[],
  filename: string,
  preferredCampus?: string,
): Promise<string | null> {
  const file = safeSegment(filename);
  if (!file) return null;
  const category = categorySegments.map((segment) => safeSegment(segment)).filter(Boolean);
  const folders: string[] = [];
  const add = (folder: string) => {
    if (!folders.includes(folder)) folders.push(folder);
  };
  if (preferredCampus) add(campusFolderName(preferredCampus));
  try {
    const entries = await readdir(uploadsRoot(), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) add(entry.name);
    }
  } catch {
    // No uploads folder yet — only the legacy location may exist.
  }
  for (const folder of folders) {
    const candidate = path.join(uploadsRoot(), folder, ...category, file);
    if (await fileExists(candidate)) return candidate;
  }
  const legacy = path.join(legacyStorageRoot(), ...category, file);
  if (await fileExists(legacy)) return legacy;
  return null;
}

export async function readStoredFile(
  categorySegments: string[],
  filename: string,
  preferredCampus?: string,
): Promise<Buffer> {
  const filePath = await findStoredFile(categorySegments, filename, preferredCampus);
  if (!filePath) {
    const error = new Error("File not found") as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  return readFile(filePath);
}

export async function removeStoredFile(
  categorySegments: string[],
  filename: string,
  preferredCampus?: string,
): Promise<void> {
  const filePath = await findStoredFile(categorySegments, filename, preferredCampus);
  if (filePath) await rm(filePath, { force: true });
}

/** Moves an existing file into the chosen campus folder (no-op when already there). */
export async function moveStoredFileToCampus(
  campusName: string,
  categorySegments: string[],
  filename: string,
): Promise<string | null> {
  const file = safeSegment(filename);
  if (!file) return null;
  const existing = await findStoredFile(categorySegments, file, campusName);
  if (!existing) return null;
  const directory = campusUploadDir(campusName, ...categorySegments);
  const target = path.join(directory, file);
  if (existing === target) return target;
  await mkdir(directory, { recursive: true });
  if (await fileExists(target)) {
    await rm(existing, { force: true });
    return target;
  }
  try {
    await rename(existing, target);
  } catch {
    await cp(existing, target, { force: true });
    await rm(existing, { force: true });
  }
  return target;
}

/** Keeps the folder named after the campus when a campus is renamed. */
export async function renameCampusUploadFolder(oldName: string, newName: string): Promise<void> {
  const oldPath = campusUploadRoot(oldName);
  const newPath = campusUploadRoot(newName);
  if (oldPath === newPath) return;
  try {
    const info = await stat(oldPath);
    if (!info.isDirectory()) throw new Error("not a directory");
  } catch {
    await ensureCampusUploadFolder(newName);
    return;
  }
  let targetExists = false;
  try {
    targetExists = (await stat(newPath)).isDirectory();
  } catch {
    targetExists = false;
  }
  if (!targetExists) {
    await mkdir(path.dirname(newPath), { recursive: true });
    await rename(oldPath, newPath);
    return;
  }
  await cp(oldPath, newPath, { recursive: true, force: false, errorOnExist: false });
  await rm(oldPath, { recursive: true, force: true });
}

/** Removes the campus folder only when it is empty (used after a permanent delete). */
export async function removeCampusUploadFolderIfEmpty(campusName: string): Promise<void> {
  try {
    await rmdir(campusUploadRoot(campusName));
  } catch {
    // Not empty or already gone: leave the files/folder alone.
  }
}

/**
 * Campus folder for an upload request: the selected campus cookie wins, then
 * an explicit ?campus= / x-campus hint (LMS uploads send it), then the user's
 * own campus grant. Main admin browsing "All Campuses" lands in "All Campuses".
 */
export async function uploadCampusName(request: Request, user?: SessionUser | null): Promise<string> {
  const cookieCampus = campusFromCookie(request);
  if (cookieCampus) return cookieCampus;
  const url = new URL(request.url);
  const hinted = (url.searchParams.get("campus") || request.headers.get("x-campus") || "").trim();
  if (hinted) return hinted;
  if (user) {
    try {
      const access = await getCampusAccess(user);
      if (access.campusName) return access.campusName;
      if (access.allowedCampusNames && access.allowedCampusNames.length === 1) {
        return access.allowedCampusNames[0];
      }
    } catch {
      // Fall through to the shared folder.
    }
  }
  return FALLBACK_CAMPUS;
}
