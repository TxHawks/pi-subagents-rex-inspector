#!/usr/bin/env node
// PROTOTYPE, throwaway. Answers wayfinder ticket #8, "How should each placement look and behave?"
// https://github.com/TxHawks/pi-subagents-rex-inspector/issues/8
//
// Run it in its own Rex tab. This pane plays the parent Pi. Keys open real pi-subagents
// inspector runners (steer and stop disabled) for a finished workflow run, as a Pane,
// Floating pane or Tab, so each option can be seen live. Nothing is saved to disk.
//
//   node src/rex/placement-prototype/driver.mjs
//
// Env: PROTO_RUNNER (path to pi-subagents' inspector-runner.mjs), PROTO_RUN_DIR (an async run dir).

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const PARENT = process.env.REX_BLOCK;
if (!PARENT) { console.error("Run this inside a Rex pane (REX_BLOCK is unset)."); process.exit(1); }
const REX = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : "rex";
const NODE = process.execPath;
const HERE = path.dirname(fileURLToPath(import.meta.url));

function findRunner() {
	if (process.env.PROTO_RUNNER) return process.env.PROTO_RUNNER;
	const tail = ".pi/npm/node_modules/pi-subagents/inspector-runner.mjs";
	for (let dir = HERE; dir !== path.dirname(dir); dir = path.dirname(dir)) {
		for (const candidate of [path.join(dir, tail), path.join(dir, "main", tail)]) if (fs.existsSync(candidate)) return candidate;
	}
	throw new Error("Can't find inspector-runner.mjs; set PROTO_RUNNER.");
}

function findRun() {
	const read = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")); } catch { return undefined; } };
	if (process.env.PROTO_RUN_DIR) return { dir: process.env.PROTO_RUN_DIR, status: read(process.env.PROTO_RUN_DIR) };
	const root = path.join(os.tmpdir(), `pi-subagents-uid-${process.getuid()}`, "async-subagent-runs");
	const dirs = fs.readdirSync(root).map((name) => path.join(root, name))
		.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
	for (const dir of dirs) {
		const status = read(dir);
		if (status?.steps?.length >= 2) return { dir, status };
	}
	throw new Error("No async run with 2+ children found; set PROTO_RUN_DIR.");
}

const RUNNER = findRunner();
const RUN = findRun();
const RUN_ID = RUN.status.runId;
const RUN8 = RUN_ID.slice(0, 8);
const CHILDREN = RUN.status.steps.map((step, index) => ({ index, agent: step.agent ?? "child", label: step.label ?? step.key ?? `child ${index}` }));

// ---- knobs ---------------------------------------------------------------

const KNOBS = [
	{ key: "p", id: "run", title: "Run inspector placement", values: ["bottom, swap", "pane", "floating window", "tab"] },
	{ key: "o", id: "child", title: "Child inspector placement", values: ["bottom, swap", "pane", "floating window", "tab"] },
	{ key: "e", id: "paneAnchor", title: "Pane/bottom: split what", values: ["parent pane", "whole tab"] },
	{ key: "d", id: "paneSide", title: "Pane: first one goes", values: ["right", "below"] },
	{ key: "w", id: "paneSize", title: "Pane/bottom: its share", values: [40, 50, 33] },
	{ key: "s", id: "stack", title: "Pane: later ones", values: ["even column", "halve newest", "beside parent"] },
	{ key: "g", id: "floatGeom", title: "Floating window: where/size", values: ["right half", "centered", "bottom-right", "bottom strip"] },
	{ key: "m", id: "floatMulti", title: "Floating window: 2nd+", values: ["cascade", "same spot", "side by side"] },
	{ key: "t", id: "tabWhere", title: "Tab: position", values: ["after parent tab", "end"] },
	{ key: "l", id: "tabLabel", title: "Tab: label", values: ["agent · task", "agent #N · run", "block label"] },
	{ key: "u", id: "reuse", title: "Re-request, no focus", values: ["leave as is", "raise / restore"] },
	{ key: "n", id: "onCloseSlot", title: "Closing the bottom one", values: ["pane goes away", "previous one swaps in"] },
];
const knob = Object.fromEntries(KNOBS.map((k) => [k.id, k.values[0]]));

const PRESETS = {
	1: { name: "Side column (today's behaviour)", run: "pane", child: "pane", paneAnchor: "parent pane", paneSide: "right", paneSize: 40, stack: "halve newest" },
	2: { name: "Side column, even stacking", run: "pane", child: "pane", paneAnchor: "parent pane", paneSide: "right", paneSize: 40, stack: "even column" },
	3: { name: "Floating everything", run: "floating window", child: "floating window", floatGeom: "right half", floatMulti: "cascade" },
	4: { name: "Run as pane, children as tabs", run: "pane", child: "tab", tabWhere: "after parent tab", tabLabel: "agent · task" },
	5: { name: "Run floating centered, children as tabs", run: "floating window", child: "tab", floatGeom: "centered" },
	6: { name: "Bottom pane; a new inspector swaps in, the old one becomes a minimized floating window", run: "bottom, swap", child: "bottom, swap", paneAnchor: "parent pane", paneSize: 40, tabWhere: "after parent tab" },
};
let preset = "6 " + PRESETS[6].name;
Object.assign(knob, (({ name, ...values }) => values)(PRESETS[6]));

// ---- rex ----------------------------------------------------------------

function rex(args) {
	return execFileSync(REX, ["--autostart=false", "--timeout", "5s", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function api(method, params = {}) {
	const out = rex(["api", "call", "-s", PARENT, method, JSON.stringify(params)]);
	return out.trim() ? JSON.parse(out) : {};
}

function view() { return api("session.view"); }
function parentWindow(v) {
	return v.windows.find((w) => w.layers.some((l) => l.blocks.some((b) => b.block_id === PARENT)));
}
function findBlock(v, id) {
	for (const w of v.windows) for (const l of w.layers) if (l.blocks.some((b) => b.block_id === id)) return { window: w, layer: l };
	return undefined;
}

// ---- inspectors ---------------------------------------------------------

/** key -> { key, kind, index?, placement, id, layerId?, windowId? } */
const open = new Map();
const keyOf = (index) => (index === undefined ? "run" : `child-${index}`);
const kindOf = (index) => (index === undefined ? "Run inspector" : `Child inspector #${index}`);
const blockLabel = (index) => (index === undefined ? `pi-inspector-${RUN_ID}` : `pi-inspector-${RUN_ID}-child-${index}`);

function layoutFor(index) {
	const argv = [RUNNER, "--async-dir", RUN.dir, "--run-id", RUN_ID, "--allow-steer", "false", "--allow-stop", "false"];
	if (index !== undefined) argv.push("--index", String(index));
	return { block: { flavor: "com.superlogical.terminal.shell", label: blockLabel(index), options: {
		shell: "none", command: [NODE, ...argv], cwd: RUN.status.cwd ?? process.cwd(), exit: { on_completion: false },
	} } };
}

function prune(v) {
	const pwin = parentWindow(v);
	for (const [key, entry] of open) {
		const found = findBlock(v, entry.id);
		if (!found) { open.delete(key); continue; }
		entry.layerId = found.layer.layer_id;
		entry.windowId = found.window.window_id;
		entry.where = found.window.window_id !== pwin.window_id ? "tab"
			: found.layer.kind !== "tiled" ? (found.layer.state === "minimized" ? "minimized floating window" : "floating window")
			: entry.id === slot ? "bottom pane" : "pane";
	}
	if (slot && open.get([...open.keys()].find((k) => open.get(k).id === slot))?.where !== "bottom pane") slot = undefined;
}

const isInspector = (id) => [...open.values()].some((entry) => entry.id === id);
function blocksUnder(node) { return node.block_id ? [node.block_id] : [...blocksUnder(node.split.before), ...blocksUnder(node.split.after)]; }
function nodeId(node) { return node.block_id ?? node.split.split_id; }

/** The largest subtree around `id` holding only inspector panes: the inspector column. */
function columnRoot(layout, id) {
	const chain = [];
	const walk = (node, trail) => {
		const next = [...trail, node];
		if (node.block_id === id) { chain.push(...next); return true; }
		return Boolean(node.split) && (walk(node.split.before, next) || walk(node.split.after, next));
	};
	walk(layout, []);
	let root = chain.at(-1);
	for (let i = chain.length - 2; i >= 0; i--) {
		if (blocksUnder(chain[i]).every(isInspector)) root = chain[i];
		else break;
	}
	return root;
}

function openPane(v, index, focus) {
	const win = parentWindow(v);
	const tiled = win.layers.find((l) => l.kind === "tiled");
	const panes = [...open.values()].filter((e) => e.where === "pane" && e.windowId === win.window_id);
	const first = { horizontal: knob.paneSide === "right" };
	const along = first.horizontal ? "vertical" : "horizontal"; // how the column stacks
	let call;
	if (!panes.length || knob.stack === "beside parent") {
		const anchor = knob.paneAnchor === "whole tab" && !(panes.length && knob.stack === "beside parent") ? nodeId(tiled.layout) : PARENT;
		call = { anchor_id: anchor, direction: first.horizontal ? "horizontal" : "vertical", side: "after", ratio: 1 - (panes.length && knob.stack === "beside parent" ? 50 : knob.paneSize) / 100 };
	} else if (knob.stack === "halve newest") {
		call = { anchor_id: panes.at(-1).id, direction: along, side: "after", ratio: 0.5 };
	} else {
		const root = columnRoot(tiled.layout, panes.at(-1).id);
		const k = blocksUnder(root).length;
		call = { anchor_id: nodeId(root), direction: along, side: "after", ratio: k / (k + 1) };
	}
	const out = api("session.new_split", { ...call, layout: layoutFor(index), focus });
	return { id: out.block_ids[0], note: `new_split ${JSON.stringify({ ...call, anchor_id: call.anchor_id === PARENT ? "<parent>" : call.anchor_id.slice(0, 14) + "…", focus })}` };
}

const GEOMETRY = {
	"right half": [0.5, 0.03, 0.48, 0.94],
	centered: [0.1, 0.08, 0.8, 0.84],
	"bottom-right": [0.55, 0.48, 0.43, 0.5],
	"bottom strip": [0.02, 0.6, 0.96, 0.38],
};
const round = (n) => Math.round(n * 1000) / 1000;

function openFloat(v, index, focus) {
	const win = parentWindow(v);
	const floats = [...open.values()].filter((e) => e.placement === "floating window" && e.windowId === win.window_id);
	const [x, y, w, h] = GEOMETRY[knob.floatGeom];
	const n = floats.length;
	let bounds;
	if (knob.floatMulti === "cascade") bounds = [x + n * 0.02, y + n * 0.05, w - n * 0.02, h - n * 0.05];
	else if (knob.floatMulti === "side by side" && n) {
		// Re-tile every inspector float across the geometry's box.
		const count = n + 1;
		const wide = w >= h * 1.5;
		const box = (i) => (wide ? [x + (w / count) * i, y, w / count, h] : [x, y + (h / count) * i, w, h / count]);
		floats.forEach((entry, i) => api("session.resize_layer", { layer_id: entry.layerId, bounds: box(i).map(round) }));
		bounds = box(n);
	} else bounds = [x, y, w, h];
	bounds = bounds.map(round);
	const out = api("session.new_layer", { window_id: win.window_id, bounds, layout: layoutFor(index), focus });
	return { id: out.block_ids[0], note: `new_layer ${JSON.stringify({ bounds, focus })}` };
}

function tabLabel(index) {
	if (index === undefined) return `run ${RUN8}`;
	const child = CHILDREN[index];
	if (knob.tabLabel === "agent · task") return `${child.agent} · ${child.label}`;
	if (knob.tabLabel === "agent #N · run") return `${child.agent} #${index} · ${RUN8}`;
	return blockLabel(index);
}

function openTab(v, index, focus) {
	const label = tabLabel(index);
	const out = api("session.new_window", { window_label: label, layout: layoutFor(index), focus });
	return { id: out.block_ids[0], note: `new_window ${JSON.stringify({ window_label: label, focus })}, ${placeTab(out.window_id)}` };
}

/** Put a new tab right after the parent's tab and any inspector tabs already there. */
function placeTab(windowId) {
	if (knob.tabWhere !== "after parent tab") return "left at the end";
	const v = api("session.view");
	const order = v.windows.map((w) => w.window_id).filter((id) => id !== windowId);
	const tabs = new Set([...open.values()].filter((e) => e.where === "tab").map((e) => e.windowId));
	let at = order.indexOf(parentWindow(v).window_id) + 1;
	while (at < order.length && tabs.has(order[at])) at++;
	if (at >= order.length) return "already right after the parent tab";
	api("session.move_window", { window_id: windowId, before_window_id: order[at] });
	return "moved right after the parent tab";
}

// ---- bottom pane, swap ----------------------------------------------------
// One bottom pane shows the current inspector. A new one swaps in and the old one goes to a
// minimized floating window. Asking for a minimized one again swaps it back.

let slot; // block id of the inspector in the bottom pane
let history = []; // block ids swapped out of the bottom pane, most recent last
const displaced = (id) => { history = [...history.filter((h) => h !== id), id]; };
const shown = (id) => { history = history.filter((h) => h !== id); };
const PARK = [0.55, 0.5, 0.42, 0.45];

function slotSplit(v, blockId) {
	const tiled = parentWindow(v).layers.find((l) => l.kind === "tiled");
	const anchor = knob.paneAnchor === "whole tab" ? nodeId(tiled.layout) : PARENT;
	return { anchor, ratio: 1 - knob.paneSize / 100 };
}

function openBottom(v, index, focus) {
	if (!slot) {
		const { anchor, ratio } = slotSplit(v);
		const out = api("session.new_split", { anchor_id: anchor, direction: "vertical", side: "after", ratio, layout: layoutFor(index), focus });
		slot = out.block_ids[0];
		return { id: slot, note: `new_split below ${anchor === PARENT ? "the parent pane" : "the whole tab"}, ratio ${ratio}` };
	}
	const old = slot;
	const layer = api("session.new_layer", { window_id: parentWindow(v).window_id, bounds: PARK, layout: layoutFor(index), focus: false });
	const id = layer.block_ids[0];
	api("session.swap_blocks", { block_id: id, other_block_id: old });
	api("session.set_layer_state", { layer_id: layer.layer_id, state: "minimized" });
	displaced(old);
	slot = id;
	if (focus) api("session.focus_block", { block_id: id });
	return { id, note: `new_layer → swap_blocks with ${describe(old)} → minimized its floating window` };
}

/** Bring an open inspector into the bottom pane. */
function intoBottom(v, entry, focus) {
	if (entry.where === "bottom pane") {
		if (focus) api("session.focus_block", { block_id: entry.id });
		return focus ? "it's already in the bottom pane; focused it" : "it's already in the bottom pane; left it as is";
	}
	if (entry.where === "tab") {
		if (focus) api("session.focus_block", { block_id: entry.id });
		return focus ? "it was moved to a tab; focused it there" : "it was moved to a tab; left it there";
	}
	let did;
	if (slot) {
		const old = slot;
		api("session.swap_blocks", { block_id: entry.id, other_block_id: old });
		displaced(old);
		did = `swapped it into the bottom pane; ${describe(old)} took its ${entry.where}`;
	} else {
		const { ratio } = slotSplit(v);
		api("session.move_block", { block_id: entry.id, anchor_block_id: PARENT, direction: "vertical", side: "after", ratio });
		did = "moved it into a new bottom pane";
	}
	slot = entry.id;
	shown(entry.id);
	if (focus) { api("session.focus_block", { block_id: entry.id }); did += "; focused it"; }
	return did;
}

/** What Rex's "Move Pane to New Tab" does, done through the API. */
/** T on a row: open it in a tab, or move it to one from the bottom pane or a floating window. */
function toTab(index) {
	const v = view();
	prune(v);
	const entry = open.get(keyOf(index));
	if (!entry) {
		const opened = openTab(v, index, false);
		open.set(keyOf(index), { key: keyOf(index), kind: kindOf(index), index, placement: "tab", id: opened.id, where: "tab" });
		last = `Opened ${kindOf(index)} in a background tab.\n      ${opened.note}`;
		return;
	}
	if (entry.where === "tab") { last = `${entry.kind} is already in a tab. Enter focuses it there.`; return; }
	const from = entry.id === slot ? "the bottom pane" : `a ${entry.where}`;
	const id = entry.id;
	const label = tabLabel(entry.index);
	const placeholder = api("session.new_window", { window_label: label, focus: false,
		layout: { block: { flavor: "com.superlogical.terminal.shell", label: "placeholder", options: { shell: "none", command: ["sleep", "30"] } } } });
	api("session.move_block", { block_id: id, anchor_block_id: placeholder.block_ids[0], direction: "horizontal", side: "after", ratio: 0.5 });
	rex(["block", "close", placeholder.block_ids[0], "-s", placeholder.block_ids[0]]);
	const placed = placeTab(placeholder.window_id);
	shown(id);
	const wasSlot = slot === id;
	if (wasSlot) slot = undefined;
	last = `Moved ${entry.kind} from ${from} to tab "${label}", ${placed} (like Rex's Move Pane to New Tab, ctrl+s e).${wasSlot ? " The bottom pane is gone; the next inspector opens a new one." : ""}`;
}

function describe(id) { return [...open.values()].find((e) => e.id === id)?.kind ?? id.slice(6, 14); }

let last = "Pick a row in the Fleet list and press Enter or Space.";

function request(index, focus) {
	const key = keyOf(index);
	const how = focus ? "Fleet Enter (focus: true)" : "inspector.open (no focus)";
	const v = view();
	prune(v);
	const existing = open.get(key);
	const placement = index === undefined ? knob.run : knob.child;
	if (existing && placement === "bottom, swap") {
		last = `${how} → ${kindOf(index)} is already open (${existing.where}); ${intoBottom(v, existing, focus)}.`;
		return;
	}
	if (existing) {
		let did = "left it as is";
		if (focus) { api("session.focus_block", { block_id: existing.id }); did = "focused it (session.focus_block: switches tab, restores a minimized float)"; }
		else if (knob.reuse === "raise / restore" && existing.where.includes("floating")) {
			api("session.set_layer_state", { layer_id: existing.layerId, state: "normal" });
			api("session.raise_layer", { layer_id: existing.layerId });
			did = "restored and raised its floating window, without focus";
		}
		last = `${how} → ${kindOf(index)} is already open (${existing.where} ${existing.id.slice(6, 14)}…); ${did}.`;
		return;
	}
	const opened = placement === "bottom, swap" ? openBottom(v, index, focus)
		: placement === "pane" ? openPane(v, index, focus) : placement === "floating window" ? openFloat(v, index, focus) : openTab(v, index, focus);
	open.set(key, { key, kind: kindOf(index), index, placement, id: opened.id, where: placement });
	prune(view());
	last = `${how} → Opened ${kindOf(index)} as ${placement} ${opened.id.slice(6, 14)}…\n      ${opened.note}`;
}

// Fleet-style list: the run, then its children. The cursor picks what to inspect.
const ROWS = [undefined, ...CHILDREN.map((c) => c.index)];
let cursor = 0;

function minimizeToggle() {
	const v = view();
	prune(v);
	const floats = [...open.values()].filter((e) => e.where.includes("floating"));
	if (!floats.length) { last = "No inspectors in floating windows."; return; }
	const anyNormal = floats.some((e) => findBlock(v, e.id).layer.state !== "minimized");
	for (const e of floats) api("session.set_layer_state", { layer_id: e.layerId, state: anyNormal ? "minimized" : "normal" });
	last = `${anyNormal ? "Minimized" : "Restored"} ${floats.length} floating window(s).`;
}

let sibling;
function siblingToggle() {
	if (sibling) { try { rex(["block", "close", sibling, "-s", sibling]); } catch { /* gone */ } sibling = undefined; last = "Removed the shell beside the parent."; return; }
	const out = api("session.new_split", { anchor_id: PARENT, direction: "horizontal", side: "after", ratio: 0.76, focus: false,
		layout: { block: { flavor: "com.superlogical.terminal.shell", label: "other shell", options: {} } } });
	sibling = out.block_ids[0];
	last = "Added a shell beside the parent (like a tab that already has Pi plus another pane).";
}

function closeOne(index) {
	const v = view();
	prune(v);
	const entry = open.get(keyOf(index));
	if (!entry) { last = `inspector.close → ${kindOf(index)} isn't open.`; return; }
	const where = entry.id === slot ? "bottom pane" : entry.where;
	let note = "";
	if (entry.id === slot && knob.onCloseSlot === "previous one swaps in") {
		const pwin = parentWindow(v).window_id;
		const previous = [...history].reverse().map((id) => [...open.values()].find((e) => e.id === id))
			.find((e) => e && e.where.includes("floating") && e.windowId === pwin);
		if (previous) {
			api("session.swap_blocks", { block_id: previous.id, other_block_id: entry.id });
			shown(previous.id);
			slot = previous.id;
			note = `; ${previous.kind} swapped back into the bottom pane`;
		}
	}
	try { rex(["block", "close", entry.id, "-s", entry.id]); } catch { /* already gone */ }
	open.delete(keyOf(index));
	shown(entry.id);
	if (slot === entry.id) { slot = undefined; note = "; the bottom pane went away"; }
	last = `inspector.close → Closed ${entry.kind} (${where})${note}. The run continues.`;
}

function closeAll() {
	for (const e of open.values()) { try { rex(["block", "close", e.id, "-s", e.id]); } catch { /* already gone */ } }
	open.clear();
	slot = undefined;
	history = [];
}

// ---- screen -------------------------------------------------------------

const B = (s) => `\x1b[1m${s}\x1b[0m`;
const DIM = (s) => `\x1b[2m${s}\x1b[0m`;
const INV = (s) => `\x1b[7m${s}\x1b[0m`;

function describeTree(node, labels, depth = 0) {
	const pad = "  ".repeat(depth + 2);
	if (node.block_id) return [`${pad}${labels(node.block_id)}  ${DIM(node.rect.map((n) => n.toFixed(2)).join(","))}`];
	const { direction, ratio, before, after } = node.split;
	return [`${pad}${direction === "horizontal" ? "├ left|right" : "├ top/bottom"} ${DIM(`ratio ${ratio.toFixed(2)}`)}`,
		...describeTree(before, labels, depth + 1), ...describeTree(after, labels, depth + 1)];
}

function render() {
	let v;
	try { v = view(); prune(v); } catch (error) { v = undefined; last = String(error.stderr ?? error); }
	const lines = [];
	lines.push(`${INV(" PROTOTYPE ")} ${B("Inspector placement")}  ${DIM("ticket #8 · this pane plays the parent Pi")}`);
	lines.push(DIM(`run ${RUN8} · ${RUN.status.mode} · ${CHILDREN.length} children · ${RUN.status.state}`));
	lines.push("");
	lines.push(`${B("Preset")} ${preset}`);
	for (const [k, p] of Object.entries(PRESETS)) lines.push(DIM(`  ${k}  ${p.name}`));
	lines.push("");
	for (const k of KNOBS) {
		const values = k.values.map((value) => (value === knob[k.id] ? INV(` ${value}${k.id === "paneSize" ? "%" : ""} `) : ` ${value}${k.id === "paneSize" ? "%" : ""} `)).join(DIM("│"));
		lines.push(`  ${B(`[${k.key}]`)} ${k.title.padEnd(26)} ${values}`);
	}
	lines.push("");
	lines.push(`${B("Fleet")}  ${B("↑/↓")} or ${B("j/k")} pick · ${B("Enter")} = Fleet Enter (focus: true) · ${B("Space")} = inspector.open (no focus) · ${B("x")} close this one`);
	for (const [i, index] of ROWS.entries()) {
		const entry = open.get(keyOf(index));
		const name = index === undefined ? `Run ${RUN8} (${RUN.status.mode})` : `  Child #${index}  ${CHILDREN[index].agent}: ${CHILDREN[index].label}`;
		const where = entry ? (entry.id === slot ? "bottom pane" : entry.where) : DIM("not open");
		const row = `${i === cursor ? "›" : " "} ${name.padEnd(52)} ${where}`;
		lines.push(i === cursor ? INV(row) : row);
	}
	lines.push("");
	lines.push(`  ${B("T")} this row in a tab: opens it there in the background, or moves it from the bottom pane or a floating window`);
	lines.push(`  ${B("h")} minimize/restore floating windows   ${B("b")} add/remove a shell beside the parent   ${B("X")} close all   ${B("q")} quit`);
	lines.push("");
	lines.push(`${B("Last")} ${last}`);
	lines.push("");
	if (v) {
		const pwin = parentWindow(v);
		const active = v.windows.find((w) => w.window_id === v.active_window_id);
		const name = (id) => {
			if (id === PARENT) return B("parent Pi (this pane)");
			if (id === sibling) return "other shell";
			const entry = [...open.values()].find((e) => e.id === id);
			return entry ? `${entry.kind}${entry.id === slot ? " [bottom pane]" : ""}` : DIM(id.slice(6, 14) + "…");
		};
		lines.push(`${B("Focus")} active tab: ${active?.window_id === pwin.window_id ? "this tab" : `"${active?.label}"`} · focused block: ${name(active?.focused_block_id ?? "")}`);
		lines.push(B("This tab"));
		for (const layer of pwin.layers) {
			if (layer.kind === "tiled") lines.push(...describeTree(layer.layout, name));
			else lines.push(`    floating window ${layer.state === "minimized" ? "(minimized) " : ""}${layer.blocks.map((b) => name(b.block_id)).join(", ")}  ${DIM(layer.bounds.map((n) => n.toFixed(2)).join(","))}`);
		}
		const tabs = v.windows.map((w, i) => {
			const entry = [...open.values()].find((e) => e.windowId === w.window_id && e.where === "tab");
			const text = `${i + 1}:${w.label}`;
			return w.window_id === pwin.window_id ? B(text) : entry ? INV(text) : DIM(text);
		});
		lines.push(`${B("Tabs")} ${tabs.join("  ")}`);
	}
	process.stdout.write(`\x1b[2J\x1b[H${lines.join("\n")}\n`);
}

// ---- input --------------------------------------------------------------

function cycle(id) {
	const k = KNOBS.find((entry) => entry.id === id);
	knob[id] = k.values[(k.values.indexOf(knob[id]) + 1) % k.values.length];
	preset = "custom";
}

function handle(key) {
	try {
		const knobKey = KNOBS.find((k) => k.key === key);
		if (knobKey) cycle(knobKey.id);
		else if (PRESETS[key]) { const { name, ...values } = PRESETS[key]; Object.assign(knob, values); preset = `${key} ${name}`; }
		else if (key === "up" || key === "k") cursor = (cursor + ROWS.length - 1) % ROWS.length;
		else if (key === "down" || key === "j") cursor = (cursor + 1) % ROWS.length;
		else if (key === "\r") request(ROWS[cursor], true);
		else if (key === " ") request(ROWS[cursor], false);
		else if (key === "h") minimizeToggle();
		else if (key === "b") siblingToggle();
		else if (key === "T") toTab(ROWS[cursor]);
		else if (key === "x") closeOne(ROWS[cursor]);
		else if (key === "X") { closeAll(); last = "Closed every inspector."; }
		else if (key === "q" || key === "\u0003") { closeAll(); if (sibling) siblingToggle(); process.stdout.write("\x1b[?1049l"); process.exit(0); }
		else return;
	} catch (error) {
		last = `Error: ${(error.stderr || error.message || String(error)).trim()}`;
	}
	render();
}

process.stdout.write("\x1b[?1049h\x1b[?25l");
process.on("exit", () => process.stdout.write("\x1b[?25h\x1b[?1049l"));
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data) => {
	if (data === "\x1b[A" || data === "\x1bOA") handle("up");
	else if (data === "\x1b[B" || data === "\x1bOB") handle("down");
	else if (!data.startsWith("\x1b")) for (const key of data) handle(key);
});
process.stdout.on("resize", render);
setInterval(render, 2000).unref?.();
render();
