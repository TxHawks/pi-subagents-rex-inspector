// A lock shared across processes, using pi-subagents' lease scheme: the lock is a directory
// made with mkdir, holding an owner.json that names the owning process. A lock is taken over
// only once its owner is provably dead, never just for being old.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Clock } from "./clock.ts";

interface LockOwner {
	token: string;
	pid: number;
	hostname: string;
}

/** How often a waiter tries the lock again. */
const RETRY_MS = 50;

function readOwner(lockPath: string): LockOwner | undefined {
	try {
		const owner = JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8"));
		const valid = typeof owner?.token === "string" && /^[A-Za-z0-9-]{1,64}$/.test(owner.token)
			&& typeof owner.hostname === "string" && Number.isSafeInteger(owner.pid) && owner.pid > 0;
		return valid ? owner : undefined;
	} catch {
		return undefined;
	}
}

function isDead(owner: LockOwner): boolean {
	if (owner.hostname !== hostname()) return false;
	try {
		process.kill(owner.pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
}

/** Takes the lock if it's free or its owner is dead, and returns its release; otherwise undefined. */
function tryLock(lockPath: string): (() => void) | undefined {
	const owner: LockOwner = { token: randomUUID(), pid: process.pid, hostname: hostname() };
	try {
		mkdirSync(lockPath, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		const previous = readOwner(lockPath);
		if (!previous || !isDead(previous)) return undefined;
		// The dead owner's directory is kept under a name of its own, so a second process
		// reclaiming the same lock late can't rename a new owner's lock away.
		const retired = `${lockPath}.retired-${previous.token}`;
		try {
			renameSync(lockPath, retired);
		} catch (renameError) {
			if ((renameError as NodeJS.ErrnoException).code === "ENOENT" || readOwner(retired)?.token === previous.token) return undefined;
			throw renameError;
		}
		return tryLock(lockPath);
	}
	try {
		writeFileSync(join(lockPath, "owner.json"), JSON.stringify(owner), { flag: "wx", mode: 0o600 });
	} catch (error) {
		rmSync(lockPath, { recursive: true, force: true });
		throw error;
	}
	return () => {
		if (readOwner(lockPath)?.token === owner.token) rmSync(lockPath, { recursive: true, force: true });
	};
}

/**
 * Waits up to `waitMs` for the lock, retrying on `clock`, and returns its release.
 * Returns undefined if another live process held it the whole time.
 */
export async function acquireLock(lockPath: string, clock: Clock, waitMs: number): Promise<(() => void) | undefined> {
	const deadline = clock.now() + waitMs;
	while (true) {
		const release = tryLock(lockPath);
		if (release) return release;
		if (clock.now() >= deadline) return undefined;
		await new Promise<void>((resolve) => clock.setTimeout(resolve, RETRY_MS));
	}
}
