import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// ----------------------------
// server/chromium/crBrowser.ts
// ----------------------------
export function patchCRBrowser(project: Project) {
	// Add source file to the project
	const crBrowserSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/chromium/crBrowser.ts");

	// ------- CRBrowser Class -------
	const crBrowserClass = crBrowserSourceFile.getClassOrThrow("CRBrowser");

	// -- _onAttachedToTarget Method --
	// Patchright keeps Chromium's component extensions (e.g. Google Hangouts), so do not report their service workers.
	const serviceWorkerIfStatement = assertDefined(
		crBrowserClass
			.getMethodOrThrow("_onAttachedToTarget")
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(statement => statement.getExpression().getText() === "targetInfo.type === 'service_worker'"),
	);
	serviceWorkerIfStatement.getThenStatement().replaceWithText(`{
		const serviceWorker = new CRServiceWorker(context, session, targetInfo.url);
		const reportServiceWorker = () => {
			this._serviceWorkers.set(targetInfo.targetId, serviceWorker);
			context.emit(CRBrowserContext.CREvents.ServiceWorker, serviceWorker);
		};
		if (!targetInfo.url.startsWith('chrome-extension://')) return reportServiceWorker();
		this._isComponentExtensionWorker(session).then(
			isComponentExtension => isComponentExtension ? session.detach().catch(() => {}) : reportServiceWorker(),
			() => serviceWorker.didClose(),
		);
		return;
	}`);

	// -- _isComponentExtensionWorker Method --
	crBrowserClass.addMethod({
		name: "_isComponentExtensionWorker",
		isAsync: true,
		parameters: [{ name: "session", type: "CRSession" }],
		statements: `
			// Extension APIs are only available once the worker script has loaded.
			await new Promise(resolve => session.once('Inspector.workerScriptLoaded', resolve));
			const { result } = await session.send('Runtime.evaluate', {
				expression: 'chrome.management.getSelf().then(self => self.installType)',
				awaitPromise: true,
				returnByValue: true,
			});
			// Chromium reports its own component extensions with the "other" install type.
			return result.value === 'other';
		`,
	});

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
