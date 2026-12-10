import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// -------------------------
// server/chromium/crPage.ts
// -------------------------
export function patchCRPage(project: Project) {
	// Add source file to the project
	const crPageSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/chromium/crPage.ts");

	// ------- CRPage Class -------
	const crPageClass = crPageSourceFile.getClassOrThrow("CRPage");
	crPageClass.addProperty({
		name: "_reportAsNewPromise",
		type: "Promise<void> | undefined",
	});
	crPageClass.addMethod({
		name: "_reportAsNew",
		returnType: "Promise<void>",
		parameters: [{ name: "error", type: "Error", hasQuestionToken: true }],
		statements: "return this._reportAsNewPromise ??= this._page.reportAsNew(this._opener?._page, error);",
	});

	// -- CRPage Constructor --
	const crPageConstructor = assertDefined(
		crPageClass.getConstructors().find(ctor => {
			const params = ctor.getParameters();
			return (
				params[0]?.getName() === "client" &&
				params[1]?.getName() === "targetId" &&
				params[2]?.getName() === "browserContext" &&
				params[3]?.getName() === "opener"
			);
		}),
	);

	// Sync request interception without an unhandled rejection.
	const updateRequestInterceptionStatement = assertDefined(
		crPageConstructor.getStatements().find(statement => statement.getText() === "this.updateRequestInterception();"),
	);
	updateRequestInterceptionStatement.replaceWithText("this.updateRequestInterception().catch(() => {});");
	const initializePageStatement = assertDefined(
		crPageConstructor
			.getStatements()
			.find(statement => statement.getText().includes("this._mainFrameSession._initialize")),
	);
	initializePageStatement.replaceWithText(
		initializePageStatement
			.getText()
			.replace("this._page.reportAsNew(this._opener?._page, undefined)", "this._reportAsNew()")
			.replace("this._page.reportAsNew(this._opener?._page, error)", "this._reportAsNew(error)"),
	);

	// -- exposeBinding Method --
	crPageClass.addMethod({
		name: "exposeBinding",
		isAsync: true,
		parameters: [{ name: "binding", type: "PageBinding" }],
	});
	const crExposeBindingMethod = crPageClass.getMethodOrThrow("exposeBinding");
	// Initialize binding across all frame sessions and evaluate the binding source in all page frames
	crExposeBindingMethod.setBodyText(`
		if (binding.noGlobal)
			return;
		await this._forAllFrameSessions(frame => frame._initBinding(binding));
		await Promise.all(this._page.frames().map(frame => frame.evaluateExpression(nullProgress, binding.source, { isFunction: false, world: 'main' }).catch(e => {})));
	`);

	// -- removeExposedBinding Method --
	crPageClass.addMethod({
		name: "removeExposedBinding",
		isAsync: true,
		parameters: [{ name: "binding", type: "PageBinding" }],
	});
	const crRemoveExposedBindingMethod = crPageClass.getMethodOrThrow("removeExposedBinding");
	// Remove a disposed binding from all frame sessions
	crRemoveExposedBindingMethod.setBodyText(`
		await this._forAllFrameSessions(frame => frame._removeExposedBinding(binding));
	`);

	// -- _sessionForFrame Method --
	const sessionForFrameMethod = crPageClass.getMethodOrThrow("_sessionForFrame");
	// Replace the error message for detached frames with a more concise version
	const methodText = sessionForFrameMethod.getText();
	sessionForFrameMethod.replaceWithText(methodText.replace("Frame has been detached.", "Frame was detached"));

	// ------- FrameSession Class -------
	const frameSessionClass = crPageSourceFile.getClassOrThrow("FrameSession");
	// Add Properties to the Frame Class
	frameSessionClass.addProperty({
		name: "_exposedBindingNames",
		type: "string[]",
		initializer: "[]",
	});
	frameSessionClass.addProperty({
		name: "_exposedBindingScripts",
		type: "string[]",
		initializer: "[]",
	});

	// -- _initialize Method --
	const initializeFrameSessionMethod = frameSessionClass.getMethodOrThrow("_initialize");
	const initializeFrameSessionMethodBody = initializeFrameSessionMethod
		.getBodyOrThrow()
		.asKindOrThrow(SyntaxKind.Block);
	initializeFrameSessionMethod.insertStatements(0, `
		// Page.enable can immediately emit a dialog for a newly opened popup, so handle it before enabling.
		let initializingDialogs = this._isMainFrame();
		if (initializingDialogs)
			this._eventListeners.push(eventsHelper.addEventListener(this._client, 'Page.javascriptDialogOpening', (event: any) => {
				if (!initializingDialogs)
					return;
				this._firstNonInitialNavigationCommittedFulfill();
				this._page.frameManager.createDummyMainFrameIfNeeded();
				this._crPage._reportAsNew().then(() => this._onDialog(event));
			}));
		const pageEnablePromise = this._client.send('Page.enable');
	`);

	const promisesDeclaration = initializeFrameSessionMethod.getVariableDeclarationOrThrow("promises");
	// Find the initializer array
	const promisesInitializer = promisesDeclaration.getInitializerIfKindOrThrow(SyntaxKind.ArrayLiteralExpression);
	// Find the relevant element inside the array that we need to update
	promisesInitializer
		.getElements()
		.filter(
			element =>
				element.getText().includes("this._client.send('Runtime.enable'") ||
				element
					.getText()
					.includes("this._client.send('Runtime.addBinding', { name: PageBinding.kPlaywrightBinding })") ||
				element.getText().startsWith("this._client.send('Page.addScriptToEvaluateOnNewDocument', {"),
		)
		.forEach(element => {
			promisesInitializer.removeElement(element);
		});
	// Replace Page.enable send in promises with the early-started promise
	promisesInitializer
		.getElements()
		.filter(element => element.getText().trim() === "this._client.send('Page.enable')")
		.forEach(element => {
			element.replaceWithText("pageEnablePromise");
		});

	// Find the relevant element inside the array that we need to update
	const pageGetFrameTreeElement = assertDefined(
		promisesInitializer
			.getElements()
			.find(element => element.getText().startsWith("this._client.send('Page.getFrameTree'")),
	);
	const pageGetFrameTreeThenBlock = pageGetFrameTreeElement
		.asKindOrThrow(SyntaxKind.CallExpression)
		.getFirstDescendantByKindOrThrow(SyntaxKind.ArrowFunction)
		.getBody()
		.asKindOrThrow(SyntaxKind.Block);
	// Stop the early dialog listener after _addRendererListeners().
	const addRendererListenersStatement = assertDefined(
		pageGetFrameTreeThenBlock
			.getStatements()
			.find(statement => statement.getText() === "this._addRendererListeners();"),
	);
	pageGetFrameTreeThenBlock.insertStatements(
		addRendererListenersStatement.getChildIndex() + 1,
		"initializingDialogs = false;",
	);
	// Remove eager isolated world creation while preserving upstream's local frame collection.
	pageGetFrameTreeThenBlock
		.getStatements()
		.filter(statement => statement.getText().includes("this._client._sendMayFail('Page.createIsolatedWorld', {"))
		.forEach(statement => {
			statement.remove();
		});
	// Find the non-initial navigation branch and ensure our localFrames setup is present.
	const lifecycleEventIfStatement = assertDefined(
		initializeFrameSessionMethodBody
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(statement => statement.getText().startsWith("if (isInitialEmptyPage)")),
	);
	const lifecycleEventElseBlock = assertDefined(lifecycleEventIfStatement.getElseStatement());
	lifecycleEventElseBlock.asKindOrThrow(SyntaxKind.Block).insertStatements(0, `
			for (const frame of localFrames) {
				this._page.frameManager.frame(frame._id)._context("utility").catch(() => {});
				for (const binding of this._crPage._browserContext._pageBindings.values())
					frame.evaluateExpression(nullProgress, binding.source, { isFunction: false, world: 'main' }).catch(e => {});
			}
		`);

	// Allow focus control on pages https://github.com/Kaliiiiiiiiii-Vinyzu/patchright/issues/137#event-20580557051
	const focusEmulationIfStatement = assertDefined(
		initializeFrameSessionMethodBody
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(
				statement =>
					statement.getText().startsWith("if (this._isMainFrame()") &&
					statement.getText().includes("Emulation.setFocusEmulationEnabled"),
			),
	);
	focusEmulationIfStatement.replaceWithText(`
		if (this._isMainFrame() && !this._crPage._browserContext._options.focusControl)
			promises.push(this._client.send("Emulation.setFocusEmulationEnabled", { enabled: true }));
	`);
	// Register init scripts right after the target resumes.
	// Without Runtime.enable, Chrome runs scripts registered on a paused about:blank popup twice.
	// Binding wrappers ignore a second run, so they are registered before resuming to reach a synchronously opened popup.
	assertDefined(
		initializeFrameSessionMethodBody
			.getDescendantsOfKind(SyntaxKind.ForOfStatement)
			.find(statement => statement.getText().includes("this._crPage._page.allInitScripts()")),
	).remove();
	const resumeStatement = assertDefined(
		initializeFrameSessionMethodBody
			.getStatements()
			.find(
				statement => statement.getText() === "promises.push(this._client.send('Runtime.runIfWaitingForDebugger'));",
			),
	);
	initializeFrameSessionMethodBody.insertStatements(
		resumeStatement.getChildIndex() + 1,
		`
		if (!this._page.isStorageStatePage) {
			for (const initScript of [...this._crPage._browserContext.initScripts, ...this._crPage._page.initScripts])
				promises.push(this._evaluateOnNewDocument(initScript, 'main', true));
		}
	`,
	);
	initializeFrameSessionMethodBody.insertStatements(
		resumeStatement.getChildIndex(),
		`
		if (!this._page.isStorageStatePage) {
			for (const binding of this._crPage._page.allBindings())
				promises.push(this._initBinding(binding));
		}
	`,
	);
	assertDefined(
		initializeFrameSessionMethodBody
			.getStatements()
			.find(statement => statement.getText().startsWith("if (browserOptions.isWebView)")),
	).remove();

	// A dialog can block the first navigation from committing, so allow the initialized page to be reported and handled.
	frameSessionClass.getMethodOrThrow("_onDialog").insertStatements(0, `
		if (this._isMainFrame() && !this._page.initializedOrUndefined())
			this._firstNonInitialNavigationCommittedFulfill();
	`);
	const onDialogMethod = frameSessionClass.getMethodOrThrow("_onDialog");
	const missingDialogFrameStatement = assertDefined(
		onDialogMethod
			.getStatements()
			.find(statement => statement.getText().includes("!this._page.frameManager.frame(this._targetId)")),
	);
	missingDialogFrameStatement.replaceWithText(
		missingDialogFrameStatement
			.getText()
			.replace(
				"!this._page.frameManager.frame(this._targetId)",
				"!this._page.frameManager.frame(this._targetId) && !this._isMainFrame()",
			),
	);

	// -- _initBinding Method --
	frameSessionClass.addMethod({
		name: "_initBinding",
		isAsync: true,
		parameters: [
			{
				name: "binding",
				initializer: "PageBinding",
			},
		],
	});
	const initBindingMethod = frameSessionClass.getMethodOrThrow("_initBinding");
	initBindingMethod.setBodyText(`
		if (binding.noGlobal)
			return;
		// Remember this binding so future execution contexts get it in _onExecutionContextCreated.
		this._exposedBindingNames.push(binding.name);
		this._exposedBindingScripts.push(binding.source);

		// Install binding in all existing execution contexts.
		const contextIds = Array.from(this._contextIdToContext.keys());
		await Promise.all([
			this._client._sendMayFail('Runtime.addBinding', { name: binding.name }),
			...contextIds.map(executionContextId => this._client._sendMayFail('Runtime.addBinding', { name: binding.name, executionContextId })),
			this._evaluateOnNewDocument(binding.initScript, 'main', true),
		]);
	`);

	// -- _removeExposedBinding Method --
	frameSessionClass.addMethod({
		name: "_removeExposedBinding",
		isAsync: true,
		parameters: [{ name: "binding", type: "PageBinding" }],
	});
	const fsRemoveExposedBindingMethod = frameSessionClass.getMethodOrThrow("_removeExposedBinding");
	// Stop replaying the binding into execution contexts created later.
	fsRemoveExposedBindingMethod.setBodyText(`
		this._exposedBindingNames = this._exposedBindingNames.filter(name => name !== binding.name);
		this._exposedBindingScripts = this._exposedBindingScripts.filter(source => source !== binding.source);
		await this._client._sendMayFail('Runtime.removeBinding', { name: binding.name });
	`);

	// -- _onLifecycleEvent Method --
	const onLifecycleEventMethod = frameSessionClass.getMethodOrThrow("_onLifecycleEvent");
	onLifecycleEventMethod.setIsAsync(true);
	onLifecycleEventMethod.addStatements(`
		if (event.name !== "load")
		  return;
		// ensuring execution context
		try { await this._page.frameManager.frame(this._targetId)._context("utility") } catch { };
	`);

	// -- _eventBelongsToStaleFrame Method --
	const eventBelongsToStaleFrameMethod = frameSessionClass.getMethodOrThrow("_eventBelongsToStaleFrame");
	eventBelongsToStaleFrameMethod.setBodyText(`
		const frame = this._page.frameManager.frame(frameId);
		if (!frame)
			return true;
		let session: FrameSession;
		try {
			session = this._crPage._sessionForFrame(frame);
		} catch {
			return true;
		}
		return session && session !== this && !session._swappedIn;
	`);

	// -- _onFrameNavigated Method --´
	const onFrameNavigatedMethod = frameSessionClass.getMethodOrThrow("_onFrameNavigated");
	onFrameNavigatedMethod.setIsAsync(true);
	// Patchright keeps the back/forward cache enabled, and a restored page does not fire its load events again.
	onFrameNavigatedMethod.addParameter({ name: "type", type: "Protocol.Page.NavigationType", hasQuestionToken: true });
	assertDefined(
		frameSessionClass
			.getMethodOrThrow("_addRendererListeners")
			.getDescendantsOfKind(SyntaxKind.CallExpression)
			.find(call => call.getText() === "this._onFrameNavigated(event.frame, false)"),
	).addArgument("event.type");
	onFrameNavigatedMethod.addStatements(`
		if (type === 'BackForwardCacheRestore') {
			// Chromium only reports the restored main frame, so attach its child frames again before reporting it loaded.
			const frameTree = await this._client._sendMayFail('Page.getFrameTree');
			for (const childFrameTree of frameTree?.frameTree.childFrames || [])
				this._handleFrameTree(childFrameTree, []);
			// Restored out-of-process iframes attach before the main frame commit removes them, so attach them again.
			for (const childSession of this._childSessions) {
				const childFrameTree = await childSession._client._sendMayFail('Page.getFrameTree');
				const parentFrameId = childFrameTree?.frameTree.frame.parentId;
				if (!parentFrameId || this._page.frameManager.frame(childSession._targetId) || !this._page.frameManager.frame(parentFrameId))
					continue;
				this._page.frameManager.frameAttached(childSession._targetId, parentFrameId);
				childSession._handleFrameTree(childFrameTree.frameTree, []);
			}
			this._page.frameManager.frameLifecycleEvent(framePayload.id, 'domcontentloaded');
			this._page.frameManager.frameLifecycleEvent(framePayload.id, 'load');
		}
		const functionBindings = this._page.allBindings().filter(binding => binding.noGlobal);
		if (this._page.allBindings().length) {
			try {
				const context = await this._page.frameManager.frame(framePayload.id)._context('main');
				for (const binding of functionBindings)
					binding.dispatchFunction(this._page, context).catch(() => {});
			} catch { }
		}
		// ensuring execution context
		try { await this._page.frameManager.frame(this._targetId)._context("utility") } catch { };
	`);

	// -- _onExecutionContextCreated Method --
	const onExecutionContextCreatedMethod = frameSessionClass.getMethodOrThrow("_onExecutionContextCreated");
	onExecutionContextCreatedMethod.insertStatements(0, `
		for (const name of this._exposedBindingNames)
			this._client._sendMayFail('Runtime.addBinding', { name: name, executionContextId: contextPayload.id });
	`);
	onExecutionContextCreatedMethod.insertStatements(
		2,
		`
		if (contextPayload.auxData?.type === "worker") throw new Error("ExecutionContext is worker");
	`,
	);
	// Replace the legacy worldName branching logic with a direct assignment from contextPayload.name.
	onExecutionContextCreatedMethod
		.getStatements()
		.filter(
			statement =>
				statement.getText().includes("let worldName: types.World|null") ||
				statement.getText().includes("if (contextPayload.auxData && !!contextPayload.auxData.isDefault)") ||
				statement.getText().includes("worldName = 'main'") ||
				statement.getText().includes("else if (contextPayload.name === this._crPage.utilityWorldName)") ||
				statement.getText().includes("worldName = 'utility'"),
		)
		.forEach((statement, index) => {
			if (index === 0) statement.replaceWithText("let worldName = contextPayload.name;");
			else statement.remove();
		});
	// Guard _contextCreated to only register known worlds ('main' or 'utility')
	const contextCreatedIfStatement = assertDefined(
		onExecutionContextCreatedMethod
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(stmt => stmt.getText().includes("if (worldName)") && stmt.getText().includes("contextCreated")),
	);
	contextCreatedIfStatement.replaceWithText(`
		if (worldName && (worldName === 'main' || worldName === 'utility'))
			frame.contextCreated(worldName, context);
	`);
	// Execute all exposed binding scripts in the created execution context
	onExecutionContextCreatedMethod.addStatements(`
		for (const source of this._exposedBindingScripts) {
			this._client._sendMayFail("Runtime.evaluate", {
				expression: source,
				contextId: contextPayload.id,
				awaitPromise: true,
			})
		}
	`);

	// -- _initializeWorker Method --
	const initializeWorkerMethod = frameSessionClass.getMethodOrThrow("_initializeWorker");
	initializeWorkerMethod.setIsAsync(true);
	// Intercept the Runtime.executionContextCreated event to create execution contexts and extract globalThis objectId
	const sessionOnceCall = assertDefined(
		initializeWorkerMethod
			.getDescendantsOfKind(SyntaxKind.ExpressionStatement)
			.find(statement => statement.getText().includes("session.once('Runtime.executionContextCreated'")),
	);
	sessionOnceCall.getParentIfKindOrThrow(SyntaxKind.Block).insertStatements(
		sessionOnceCall.getChildIndex() + 1,
		`
			var globalThis = await session._sendMayFail('Runtime.evaluate', {
				expression: "this",
				serializationOptions: { serialization: "idOnly" }
			});
			if (globalThis && globalThis.result && globalThis.result.objectId) {
				var globalThisObjId = globalThis.result.objectId;
				var executionContextId = parseInt(globalThisObjId.split('.')[1], 10);
				if (!isNaN(executionContextId)) {
					worker.createExecutionContext(new CRExecutionContext(session, { id: executionContextId }));
				}
			}
		`,
	);

	// Remove `Runtime.enable` calls
	const runtimeStatementToRemove = assertDefined(
		initializeWorkerMethod
			.getStatements()
			.find(statement => statement.getText().includes("session._sendMayFail('Runtime.enable');")),
	);
	runtimeStatementToRemove.remove();

	// -- _onBindingCalled Method --
	const onBindingCalledMethod = frameSessionClass.getMethodOrThrow("_onBindingCalled");
	// Fall back to the main frame context when no context is available for binding callbacks.
	const onBindingCalledIfStatement = assertDefined(
		onBindingCalledMethod
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(
				statement =>
					statement.getExpression().getText() === "context" &&
					statement.getText().includes("await this._page.onBindingCalled(event.payload, context)"),
			),
	);
	onBindingCalledIfStatement.replaceWithText(`
		if (context) {
			await this._page.onBindingCalled(event.payload, context);
		} else {
			// Ensure execution contexts for all frames are resolved/created
			await Promise.all(this._page.frames().map(frame => frame.mainContext().catch(() => null)));
			const fallbackContext = this._contextIdToContext.get(event.executionContextId);
			if (fallbackContext) {
				await this._page.onBindingCalled(event.payload, fallbackContext);
			} else {
				// Last resort fallback
				const mainCtx = await this._page.mainFrame().mainContext().catch(() => null);
				if (mainCtx) {
					await this._page.onBindingCalled(event.payload, mainCtx);
				}
			}
		}
	`);

	// -- _evaluateOnNewDocument Method --
	frameSessionClass.getMethodOrThrow("_evaluateOnNewDocument").setBodyText(`
			const worldName = world === 'utility' ? this._crPage.utilityWorldName : undefined;
			const { identifier } = await this._client.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript.source, worldName, runImmediately });
			this._initScriptIds.set(initScript, identifier);
		`);

	// -- _removeEvaluatesOnNewDocument Method --
	frameSessionClass.getMethodOrThrow("_removeEvaluatesOnNewDocument").setBodyText(`
			const ids: string[] = [];
			for (const script of initScripts) {
				const id = this._initScriptIds.get(script);
				if (id)
					ids.push(id);
				this._initScriptIds.delete(script);
			}
			await Promise.all(ids.map(identifier => this._client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {})));
		`);

	// -- _adoptBackendNodeId Method --
	const adoptBackendNodeIdMethod = frameSessionClass.getMethodOrThrow("_adoptBackendNodeId");
	// Simplify the executionContextId lookup by accessing the delegate directly instead of casting through any.
	const resolveNodeResultStatement = assertDefined(
		adoptBackendNodeIdMethod
			.getVariableStatements()
			.find(
				statement =>
					statement.getText().includes("const result = await this._client._sendMayFail('DOM.resolveNode'") &&
					statement.getText().includes("executionContextId: (to.delegate as CRExecutionContext)._contextId"),
			),
	);
	const executionContextIdAssignment = assertDefined(
		resolveNodeResultStatement
			.getDescendantsOfKind(SyntaxKind.PropertyAssignment)
			.find(assignment => assignment.getName() === "executionContextId"),
	);
	executionContextIdAssignment.setInitializer("to.delegate._contextId");
}
