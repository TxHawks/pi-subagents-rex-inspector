import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Writes JSON to a temp file next to `path`, then renames it over `path`. */
export function writeJsonAtomic(path: string, value: unknown, dirMode?: number): void {
	mkdirSync(dirname(path), { recursive: true, mode: dirMode });
	const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
		renameSync(temp, path);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}
