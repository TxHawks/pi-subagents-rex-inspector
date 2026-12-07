// The parts of Rex's `session.view` the plugin reads.

export interface ViewLayer {
	layer_id: string;
	kind: string;
	state?: string;
	blocks: { block_id: string; label?: string }[];
}

export interface ViewWindow {
	window_id: string;
	label?: string;
	focused_block_id?: string;
	layers: ViewLayer[];
}

export interface SessionView {
	session_id?: string;
	label?: string;
	active_window_id?: string;
	windows: ViewWindow[];
}

/** The window and layer holding a block, if the view shows it. */
export function locateBlock(view: SessionView, blockId: string): { window: ViewWindow; layer: ViewLayer } | undefined {
	for (const window of view.windows ?? []) {
		for (const layer of window.layers ?? []) {
			if (layer.blocks?.some((block) => block.block_id === blockId)) return { window, layer };
		}
	}
	return undefined;
}
