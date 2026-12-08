import type { Project } from "ts-morph";

// ------------------------------
// injected/src/injectedScript.ts
// ------------------------------
export function patchInjectedScript(project: Project) {
	// Add source file to the project
	const injectedScriptSourceFile = project.addSourceFileAtPath("packages/injected/src/injectedScript.ts");

	// ------- InjectedScript Class -------
	const injectedScriptClass = injectedScriptSourceFile.getClassOrThrow("InjectedScript");

	// -- markTargetElements Method --
	// Marker events would reach page listeners, so hand the targets to the trace snapshot streamer in this world directly.
	injectedScriptClass.getMethodOrThrow("markTargetElements").setBodyText(`
		const snapshotStreamer = Object.keys(this.window).find(key => key.startsWith('__playwright_snapshot_streamer_'));
		if (snapshotStreamer)
			(this.window as any)[snapshotStreamer].markTargetElements(markedElements);
	`);

	// -- _setupGlobalListenersRemovalDetection Method --
	// The check event is dispatched on the shared window, so give it a name page listeners cannot know.
	injectedScriptClass
		.getMethodOrThrow("_setupGlobalListenersRemovalDetection")
		.getVariableDeclarationOrThrow("customEventName")
		.setInitializer("Math.random().toString(36).slice(2)");
}
