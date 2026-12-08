import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// ------------------------
// server/frameSelectors.ts
// ------------------------
export function patchFrameSelectors(project: Project) {
	// Add source file to the project
	const frameSelectorsSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/frameSelectors.ts");
	// Add the custom import and comment at the start of the file
	frameSelectorsSourceFile.addImportDeclaration({
		moduleSpecifier: "./dom",
		namedImports: ["ElementHandle"],
	});
	frameSelectorsSourceFile.addImportDeclaration({
		moduleSpecifier: "./progress",
		namedImports: ["nullProgress"],
	});
	frameSelectorsSourceFile.addImportDeclaration({
		moduleSpecifier: "./chromium/protocol",
		namedImports: ["Protocol"],
		isTypeOnly: true,
	});

	// ------- FrameSelectors Class -------
	const frameSelectorsClass = frameSelectorsSourceFile.getClassOrThrow("FrameSelectors");

	// -- _hasClosedShadowRoots Method --
	frameSelectorsClass.addMethod({ name: "_hasClosedShadowRoots", isAsync: true });
	frameSelectorsClass.getMethodOrThrow("_hasClosedShadowRoots").setBodyText(`
		const client = this.frame._page.delegate._sessionForFrame(this.frame)._client as any;
		if (!client._closedShadowRoots) {
			const cache = client._closedShadowRoots = { generation: 0, result: undefined as boolean | undefined };
			const invalidate = () => {
				cache.generation++;
				cache.result = undefined;
			};
			for (const event of ["DOM.documentUpdated", "DOM.setChildNodes", "DOM.childNodeInserted", "DOM.childNodeRemoved", "DOM.childNodeCountUpdated", "DOM.shadowRootPushed", "DOM.shadowRootPopped"])
				client.on(event, invalidate);
		}
		const cache = client._closedShadowRoots;
		if (cache.result !== undefined)
			return cache.result;
		const generation = cache.generation;
		const { root } = await client.send("DOM.getDocument", { depth: -1, pierce: true });
		let result = false;
		const nodes = [root];
		while (nodes.length && !result) {
			const node = nodes.pop()!;
			result = !!node.shadowRoots?.some(root => root.shadowRootType === "closed");
			nodes.push(...node.children || [], ...node.shadowRoots || []);
			if (node.contentDocument)
				nodes.push(node.contentDocument);
		}
		if (generation === cache.generation)
			cache.result = result;
		return result;
	`);

	// Keep upstream's multi-frame resolution and handle/value semantics for closed shadow roots.
	const callOnSelectorInternalMethod = frameSelectorsClass.getMethodOrThrow("_callOnSelectorInternal");
	const getResultDeclaration = assertDefined(
		callOnSelectorInternalMethod
			.getDescendantsOfKind(SyntaxKind.VariableDeclaration)
			.find(d => d.getName() === "getResult"),
	);
	const getResultFunction = getResultDeclaration.getInitializerIfKindOrThrow(SyntaxKind.ArrowFunction);
	const elementsDeclaration = assertDefined(
		getResultFunction
			.getDescendantsOfKind(SyntaxKind.VariableDeclaration)
			.find(
				d =>
					d.getName() === "elements" &&
					d.getInitializerIfKind(SyntaxKind.CallExpression)?.getExpression().getText() === "injected.querySelectorAll",
			),
	);
	elementsDeclaration.setInitializer(`params.elements || ${elementsDeclaration.getInitializerOrThrow().getText()}`);
	const evaluationParams = assertDefined(
		getResultFunction
			.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)
			.find(o => o.getProperty("functionText") && o.getProperty("returnByValue")),
	);
	evaluationParams.addShorthandPropertyAssignment({ name: "elements" });
	const getResultBody = getResultFunction
		.getBody()
		.asKindOrThrow(SyntaxKind.Block)
		.getStatements()
		.map(s => s.getText())
		.join("\n");
	getResultFunction.setBodyText(`
		const elements = !scope && await frame.selectors._hasClosedShadowRoots()
			? await frame.querySelectorAll(nullProgress, stringifySelector(info.parsed)) : undefined;
		try {
			${getResultBody}
		} finally {
			for (const element of elements || [])
				element.dispose();
		}
	`);

	// -- queryArrayInMainWorld Method --
	const queryArrayInMainWorldMethod = frameSelectorsClass.getMethodOrThrow("queryArrayInMainWorld");
	if (!queryArrayInMainWorldMethod.getParameter("isolatedContext"))
		queryArrayInMainWorldMethod.addParameter({
			name: "isolatedContext",
			type: "boolean",
			hasQuestionToken: true,
		});
	// Update mainWorld property based on isolatedContext parameter
	const resolveInjectedCall = queryArrayInMainWorldMethod
		.getDescendantsOfKind(SyntaxKind.CallExpression)
		.find(
			callExpr =>
				callExpr.getExpression().getText() === "this.callOnSelectorHandle" &&
				callExpr.getArguments()[0]?.getKind() === SyntaxKind.ObjectLiteralExpression,
		);
	const mainWorldProp = assertDefined(
		assertDefined(resolveInjectedCall)
			.getArguments()[0]
			.asKindOrThrow(SyntaxKind.ObjectLiteralExpression)
			.getProperty("mainWorld"),
	);
	if (mainWorldProp.getText() === "mainWorld: true") mainWorldProp.replaceWithText("mainWorld: !isolatedContext");
	assertDefined(
		queryArrayInMainWorldMethod
			.getDescendantsOfKind(SyntaxKind.VariableDeclaration)
			.find(d => d.getName() === "context"),
	).setInitializer("await this.frame.context(isolatedContext ? 'utility' : 'main')");

	// Keep upstream's iframe visibility and validation when querying closed shadow roots.
	const queryFramesMethod = frameSelectorsClass.getMethodOrThrow("_queryFrames");
	const queryDeclaration = assertDefined(
		queryFramesMethod.getDescendantsOfKind(SyntaxKind.VariableDeclaration).find(d => d.getName() === "query"),
	);
	const queryFunction = queryDeclaration.getInitializerIfKindOrThrow(SyntaxKind.ArrowFunction);
	const queryCall = assertDefined(
		queryFunction
			.getDescendantsOfKind(SyntaxKind.CallExpression)
			.find(call => call.getExpression().getText() === "injected.evaluateHandle"),
	);
	const queryCallback = queryCall.getArguments()[0].asKindOrThrow(SyntaxKind.ArrowFunction);
	queryCallback.getParameters()[1].replaceWithText("{ info, scope, selectorString, elements: matches }");
	const queriedElements = assertDefined(
		queryCallback.getDescendantsOfKind(SyntaxKind.VariableDeclaration).find(d => d.getName() === "elements"),
	);
	queriedElements.setInitializer(`matches || ${queriedElements.getInitializerOrThrow().getText()}`);
	queryCall.getArguments()[1].asKindOrThrow(SyntaxKind.ObjectLiteralExpression).addShorthandPropertyAssignment({
		name: "elements",
	});
	const queryBody = queryFunction
		.getBody()
		.asKindOrThrow(SyntaxKind.Block)
		.getStatements()
		.map(s => s.getText())
		.join("\n");
	queryFunction.setBodyText(`
		const elements = await frame.selectors._hasClosedShadowRoots()
			? await frame.querySelectorAll(nullProgress, stringifySelector(info.parsed), scope) : undefined;
		try {
			${queryBody}
		} finally {
			for (const element of elements || [])
				element.dispose();
		}
	`);
	const contentFrameDeclaration = assertDefined(
		queryFunction.getDescendantsOfKind(SyntaxKind.VariableDeclaration).find(d => d.getName() === "contentFrame"),
	);
	contentFrameDeclaration.setInitializer(`handle && await handle.evaluateInUtility(([injected, node]) => node.isConnected, {}).catch(() => false)
		? await frame._page.delegate.getContentFrame(handle) : null`);

	// Lazy contexts must be created even when searching multiple frames, without waiting on stalled frames.
	for (const method of [queryFramesMethod, callOnSelectorInternalMethod]) {
		const contextDeclaration = assertDefined(
			method.getDescendantsOfKind(SyntaxKind.VariableDeclaration).find(d => d.getName() === "context"),
		);
		const world = method === queryFramesMethod ? "info.world" : "world";
		contextDeclaration.setInitializer(`noStall ? await frame.raceAgainstEvaluationStallingEvents(() => frame.context(${world})).catch(e => {
			if (e instanceof EvaluationStalledError)
				return null;
			throw e;
		}) : await frame.context(${world})`);
	}

	// Resolve a single matching frame for Patchright's custom selector operations.
	frameSelectorsClass.addMethod({
		name: "resolveInjectedForSelector",
		isAsync: true,
		parameters: [{ name: "target", type: "types.SelectorTarget & { mainWorld?: boolean }" }],
		statements: `
			const frames = await this.resolveFramesForSelector(target);
			let result: { frame: Frame, info: SelectorInfo, injected: JSHandle<InjectedScript>, frameVisible: boolean, scope?: ElementHandle } | null = null;
			for (const resolved of frames) {
				const getMatch = async () => {
					const context = await resolved.frame.context(target.mainWorld ? 'main' : resolved.info.world);
					const injected = await context.injectedScript();
					if (frames.length > 1) {
						let count = await injected.evaluate((injected, { info, scope }) => injected.querySelectorAll(info.parsed, scope || document).length, { info: resolved.info, scope: resolved.scope });
						if (!count && !resolved.scope) {
							const elements = await resolved.frame.querySelectorAll(nullProgress, stringifySelector(resolved.info.parsed));
							count = elements.length;
							for (const element of elements)
								element.dispose();
						}
						if (!count)
							return null;
					}
					return { ...resolved, injected };
				};
				const match = frames.length > 1 ? await resolved.frame.raceAgainstEvaluationStallingEvents(getMatch).catch(e => {
					if (e instanceof EvaluationStalledError)
						return null;
					throw e;
				}) : await getMatch();
				if (!match)
					continue;
				if (result)
					throw new NonRecoverableDOMError('frameLocator() matched elements in multiple frames.');
				result = match;
			}
			return result;
		`,
	});

	// -- _findElementPositionInDomTree Method --
	frameSelectorsClass.addMethod({
		name: "_findElementPositionInDomTree",
		isAsync: true,
		parameters: [
			{ name: "element", type: "{ backendNodeId: number }" },
			{ name: "queryingElement", type: "Protocol.DOM.Node" },
			{ name: "context", type: "FrameExecutionContext" },
			{ name: "currentIndex", type: "string" },
		],
	});
	const findElementPositionInDomTreeMethod = frameSelectorsClass.getMethodOrThrow("_findElementPositionInDomTree");
	findElementPositionInDomTreeMethod.setBodyText(`
		// Get Element Position in DOM Tree by Indexing it via their children indexes, like a search tree index
		// Check if backendNodeId matches, if so, return currentIndex
		if (element.backendNodeId === queryingElement.backendNodeId)
			return currentIndex;

		// Iterating through children of queryingElement
		for (const [childrenNodeIndex, child] of (queryingElement.children || []).entries()) {
			// Further querying the child recursively and appending the children index to the currentIndex
			const childIndex = await this._findElementPositionInDomTree(element, child, context, currentIndex + "." + childrenNodeIndex.toString());
			if (childIndex !== null) return childIndex;
		}

		for (const shadowRoot of queryingElement.shadowRoots || []) {
			// For CSRs, we dont have to append its index because patchright treats CSRs like they dont exist
			if (shadowRoot.shadowRootType === "closed" && shadowRoot.backendNodeId && !shadowRoot.children) {
				// Resolve the CDP client for the current context so closed shadow roots can be traversed safely.
				const client = context.frame._page.delegate._sessionForFrame(context.frame)._client;
				const describedShadowRoot = await client.send("DOM.describeNode", { backendNodeId: shadowRoot.backendNodeId, depth: -1, pierce: true });
				if (describedShadowRoot && describedShadowRoot.node) {
					const childIndex = await this._findElementPositionInDomTree(element, describedShadowRoot.node, context, currentIndex);
					if (childIndex !== null) return childIndex;
				}
			}
			// Traverse into shadow root children (open and closed) to properly position elements inside shadow DOMs
			for (const [shadowChildIndex, shadowChild] of (shadowRoot.children || []).entries()) {
				const childIndex = await this._findElementPositionInDomTree(element, shadowChild, context, currentIndex + "." + shadowChildIndex.toString());
				if (childIndex !== null) return childIndex;
			}
		}
		return null;
	`);
}
