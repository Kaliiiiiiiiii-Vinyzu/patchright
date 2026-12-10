import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// -------------
// server/dom.ts
// -------------
export function patchDom(project: Project) {
	// Add source file to the project
	const domSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/dom.ts");

	// ------- ElementHandle Class -------
	const elementHandleClass = domSourceFile.getClassOrThrow("ElementHandle");

	// -- constructor --
	// Keep the preview promise, so dispatchers can wait for the preview before returning the handle.
	elementHandleClass.addProperty({ name: "_previewPromise", type: "Promise<void>" });
	assertDefined(
		elementHandleClass
			.getConstructors()[0]
			.getStatements()
			.find(statement => statement.getText().startsWith("this._initializePreview()")),
	).replaceWithText("this._previewPromise = this._initializePreview().catch(e => {});");

	// -- _initializePreview Method --
	// Build the preview in the utility world, so main world handles don't run the injected script in the page.
	elementHandleClass.getMethodOrThrow("_initializePreview").setBodyText(`
		const utility = await this._frame.utilityContext();
		const handle = this._context === utility ? this : await this._page.delegate.adoptElementHandle(this, utility);
		try {
			const injected = await utility.injectedScript();
			this._setPreview(await injected.evaluate((injected, e) => 'JSHandle@' + injected.previewNode(e), handle));
		} finally {
			if (handle !== this)
				handle.dispose();
		}
	`);

	// -- evalOnSelector Method --
	// -- evalOnSelectorAll Method --
	// Forward the isolatedContext option to the frame, like Page and Frame do.
	for (const methodName of ["evalOnSelector", "evalOnSelectorAll"]) {
		const method = elementHandleClass.getMethodOrThrow(methodName);
		method.addParameter({ name: "isolatedContext", type: "boolean", hasQuestionToken: true });
		assertDefined(
			method
				.getDescendantsOfKind(SyntaxKind.CallExpression)
				.find(call => call.getExpression().getText() === `this._frame.${methodName}`),
		).addArgument("isolatedContext");
	}
}
