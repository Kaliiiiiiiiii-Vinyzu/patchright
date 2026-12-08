import type { Project } from "ts-morph";

// ----------------------------
// server/chromium/crBrowser.ts
// ----------------------------
export function patchCRBrowser(project: Project) {
	// Add source file to the project
	const crBrowserSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/chromium/crBrowser.ts");

	// ------- CRDevTools Class -------
	const crBrowserContextClass = crBrowserSourceFile.getClassOrThrow("CRBrowserContext");

	// -- doRemoveInitScripts Method --
	const doRemoveInitScriptsMethod = crBrowserContextClass.getMethodOrThrow("doRemoveInitScripts");
	doRemoveInitScriptsMethod.setBodyText(`
		for (const page of this.pages())
			await (page.delegate as CRPage).removeInitScripts(initScripts);
	`);

	// -- doExposeBinding Method --
	crBrowserContextClass.addMethod({
		name: "doExposeBinding",
		isAsync: true,
		parameters: [{ name: "binding", type: "PageBinding" }],
	});
	const doExposeBindingMethod = crBrowserContextClass.getMethodOrThrow("doExposeBinding");
	doExposeBindingMethod.setBodyText(`
		for (const page of this.pages())
			await (page.delegate as CRPage).exposeBinding(binding);
	`);

	// -- doRemoveExposedBinding Method --
	crBrowserContextClass.addMethod({
		name: "doRemoveExposedBinding",
		isAsync: true,
		parameters: [{ name: "binding", type: "PageBinding" }],
	});
	const doRemoveExposedBindingMethod = crBrowserContextClass.getMethodOrThrow("doRemoveExposedBinding");
	doRemoveExposedBindingMethod.setBodyText(`
		for (const page of this.pages())
			await (page.delegate as CRPage).removeExposedBinding(binding);
	`);
}
