import { type Project, Scope, SyntaxKind, VariableDeclarationKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// -----------------------------------
// server/chromium/crNetworkManager.ts
// -----------------------------------
export function patchCRNetworkManager(project: Project) {
	// Add source file to the project
	const crNetworkManagerSourceFile = project.addSourceFileAtPath(
		"packages/playwright-core/src/server/chromium/crNetworkManager.ts",
	);
	// ------- CRNetworkManager Class -------
	const crNetworkManagerClass = crNetworkManagerSourceFile.getClassOrThrow("CRNetworkManager");

	// -- _onRequest Method --
	const onRequestMethod = crNetworkManagerClass.getMethodOrThrow("_onRequest");
	// Find the route assignment, whether it is still pristine or already expanded.
	const routeAssignment = assertDefined(
		onRequestMethod.getDescendantsOfKind(SyntaxKind.BinaryExpression).find(expr => {
			if (expr.getLeft().getText() !== "route") return false;
			return expr
				.getRight()
				.getText()
				.startsWith("new RouteImpl(requestPausedSessionInfo!.session, requestPausedEvent.requestId");
		}),
	);
	// Adding new parameter to the RouteImpl call
	routeAssignment
		.getRight()
		.replaceWithText("new RouteImpl(requestPausedSessionInfo!.session, requestPausedEvent.requestId, this._page)");

	// -- _updateProtocolRequestInterceptionForSession Method --
	const updateProtocolRequestInterceptionForSessionMethod = crNetworkManagerClass.getMethodOrThrow(
		"_updateProtocolRequestInterceptionForSession",
	);
	// Replace cache disabled logic: keep cache enabled unless user has route interceptors
	updateProtocolRequestInterceptionForSessionMethod
		.getStatements()
		.filter(statement =>
			statement
				.getText()
				.includes("const cachePromise = info.session.send('Network.setCacheDisabled', { cacheDisabled: enabled });"),
		)
		.forEach(statement => {
			statement.replaceWithText(`
				const hasHarRecorders = !!this._page?.browserContext?._harRecorders?.size;
				const userInterception = this._page ? this._page.needsRequestInterception() : false;
				const cachePromise = info.session.send('Network.setCacheDisabled', { cacheDisabled: userInterception || hasHarRecorders });
			`);
		});

	// -- setRequestInterception Method --
	// Always update cache state so user-added routes trigger cache bypass
	const setRequestInterceptionMethod = crNetworkManagerClass.getMethodOrThrow("setRequestInterception");
	setRequestInterceptionMethod.getBodyOrThrow().asKindOrThrow(SyntaxKind.Block).addStatements(`
			if (this._page)
				await this._forEachSession(info => info.session.send('Network.setCacheDisabled', { cacheDisabled: this._page.needsRequestInterception() }));
		`);

	// -- _onRequest Method --
	const onRequestHandlerMethod = crNetworkManagerClass.getMethodOrThrow("_onRequest");
	const onRequestHandlerMethodBody = onRequestHandlerMethod.getBodyOrThrow().asKindOrThrow(SyntaxKind.Block);

	// Move `const isInterceptedOptionsPreflight` up before frame resolution so it's defined before first use
	const preflightStatementNode = assertDefined(
		onRequestHandlerMethodBody.getStatements().find(s => s.getText().includes("const isInterceptedOptionsPreflight")),
	);
	const preflightStatementText = preflightStatementNode.getText();
	preflightStatementNode.remove();

	// Insert before the `let frame` statement so it's defined early enough
	const frameStatement = assertDefined(
		onRequestHandlerMethodBody.getStatements().find(s => s.getText().startsWith("let frame")),
	);
	const frameIndex = frameStatement.getChildIndex();
	onRequestHandlerMethodBody.insertStatements(frameIndex, preflightStatementText);
	// OPTIONS preflight bypass: when Patchright's always-on interception catches OPTIONS but no user routes exist
	onRequestHandlerMethodBody.insertStatements(
		frameIndex + 1,
		`
		if (isInterceptedOptionsPreflight && !(this._page || this._serviceWorker).needsRequestInterception()) {
			requestPausedSessionInfo!.session._sendMayFail('Fetch.continueRequest', { requestId: requestPausedEvent!.requestId });
			return;
		}
	`,
	);
	// Guard null page delegate when resolving synthetic main-frame id.
	onRequestHandlerMethodBody.getStatements().forEach(statement => {
		if (
			statement
				.getText()
				.includes("if (!frame && this._page && requestWillBeSentEvent.frameId === (this._page?.delegate)._targetId)")
		)
			statement.replaceWithText(`
				const pageDelegate = this._page?.delegate;
				if (!frame && pageDelegate && requestWillBeSentEvent.frameId === pageDelegate._targetId) {
					frame = this._page.frameManager.frameAttached(requestWillBeSentEvent.frameId, null);
				}
			`);
	});
	const provisionalHeadersStatement = assertDefined(
		onRequestHandlerMethod
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(
				statement =>
					statement.getExpression().getText() === "route" &&
					statement.getText().includes("request.request.setRawRequestHeaders"),
			),
	);
	provisionalHeadersStatement
		.getExpression()
		.replaceWithText("route && (this._page?.needsRequestInterception() || !!this._serviceWorker)");

	// -- _onRequestPaused Method --
	const onRequestPausedMethod = crNetworkManagerClass.getMethodOrThrow("_onRequestPaused");
	// With the cache enabled, Chromium can restart requests that were continued without a route (e.g. auth-only interception).
	const restartedRequestIfStatement = assertDefined(
		onRequestPausedMethod
			.getDescendantsOfKind(SyntaxKind.IfStatement)
			.find(
				statement => statement.getExpression().getText() === "alreadyContinuedParams && !event.redirectedRequestId",
			),
	);
	restartedRequestIfStatement
		.getExpression()
		.replaceWithText(
			"(alreadyContinuedParams || (existingRequest && !existingRequest._originalRequestRoute)) && !event.redirectedRequestId",
		);

	// Cached requests do not produce Fetch.requestPaused, so finish pairing them from the Network event.
	const onRequestServedFromCacheMethod = crNetworkManagerClass.getMethodOrThrow("_onRequestServedFromCache");
	onRequestServedFromCacheMethod.getBodyOrThrow().asKindOrThrow(SyntaxKind.Block).addStatements(`
			const requestWillBeSentEvent = this._requestIdToRequestWillBeSentEvent.get(event.requestId);
			if (requestWillBeSentEvent) {
				this._onRequest(requestWillBeSentEvent.sessionInfo, requestWillBeSentEvent.event, undefined, undefined);
				this._requestIdToRequestWillBeSentEvent.delete(event.requestId);
			}
		`);

	// ------- RouteImpl Class -------
	const routeImplClass = crNetworkManagerSourceFile.getClassOrThrow("RouteImpl");
	const fulfilledProperty = routeImplClass.getPropertyOrThrow("_fulfilled");
	routeImplClass.insertProperty(routeImplClass.getMembers().indexOf(fulfilledProperty) + 1, {
		name: "_fulfilledSetCookieHeaders",
		type: "types.HeadersArray",
		initializer: "[]",
	});
	routeImplClass.addProperty({
		name: "_fulfilledResponse",
		type: 'Pick<Protocol.Network.Response, "status" | "statusText" | "headers"> | undefined',
	});

	// -- RouteImpl Constructor --
	const routeImplConstructor = assertDefined(
		routeImplClass.getConstructors().find(ctor => {
			const params = ctor.getParameters();
			return params[0]?.getName() === "session" && params[1]?.getName() === "interceptionId";
		}),
	);
	// Add the new `page` parameter property
	routeImplConstructor.addParameter({ name: "_page", type: "Page | null", scope: Scope.Private, isReadonly: true });

	// -- fulfill Method --
	// Remember fulfilled Set-Cookie headers and service worker responses, Chromium does not report them.
	const fulfillMethod = routeImplClass.getMethodOrThrow("fulfill");
	const responseHeadersStatement = fulfillMethod.getVariableStatementOrThrow("responseHeaders");
	fulfillMethod.insertStatements(
		responseHeadersStatement.getChildIndex() + 1,
		`
		this._fulfilledSetCookieHeaders = responseHeaders.filter(header => header.name.toLowerCase() === 'set-cookie');
		if (!this._page)
			this._fulfilledResponse = {
				status: response.status,
				statusText: network.statusText(response.status),
				headers: headersArrayToObject(responseHeaders),
			};
	`,
	);

	// Chromium omits Set-Cookie from Network response events for fulfilled requests.
	const createResponseMethod = crNetworkManagerClass.getMethodOrThrow("_createResponse");
	const responseDeclaration = assertDefined(
		createResponseMethod
			.getDescendantsOfKind(SyntaxKind.VariableDeclaration)
			.find(
				declaration =>
					declaration.getName() === "response" &&
					declaration.getInitializer()?.getText().startsWith("new network.Response("),
			),
	);
	const responseConstructor = responseDeclaration.getInitializerOrThrow().asKindOrThrow(SyntaxKind.NewExpression);
	responseConstructor.getArguments()[3].replaceWithText("responseHeaders");
	const responseStatement = responseDeclaration.getVariableStatementOrThrow();
	const createResponseBody = createResponseMethod.getBodyOrThrow().asKindOrThrow(SyntaxKind.Block);
	const responseStatementIndex = createResponseBody.getStatements().indexOf(responseStatement);
	createResponseBody.insertStatements(
		responseStatementIndex,
		`
		const responseHeaders = headersObjectToArray(responsePayload.headers);
		const fulfilledSetCookieHeaders = request._originalRequestRoute?._fulfilledSetCookieHeaders ?? [];
		if (fulfilledSetCookieHeaders.length && !responseHeaders.some(header => header.name.toLowerCase() === 'set-cookie'))
			responseHeaders.push(...fulfilledSetCookieHeaders);
	`,
	);

	// Chromium can finish a fulfilled service worker request without emitting its response.
	const onLoadingFinishedMethod = crNetworkManagerClass.getMethodOrThrow("_onLoadingFinished");
	const finishedResponseDeclaration = onLoadingFinishedMethod.getVariableDeclarationOrThrow("response");
	const finishedResponseStatement = finishedResponseDeclaration.getVariableStatementOrThrow();
	finishedResponseStatement.setDeclarationKind(VariableDeclarationKind.Let);
	onLoadingFinishedMethod.insertStatements(
		finishedResponseStatement.getChildIndex() + 1,
		`
		const fulfilledResponse = this._serviceWorker && request._originalRequestRoute?._fulfilledResponse;
		if (!response && fulfilledResponse) {
			response = this._createResponse(request, {
				...fulfilledResponse,
				url: request.request.url(),
				mimeType: '', charset: '', connectionReused: false, connectionId: 0,
				encodedDataLength: event.encodedDataLength, securityState: 'unknown',
			}, false);
			this._serviceWorker!.requestReceivedResponse(response);
		}
	`,
	);
	const updatedResponseStatementIndex = createResponseBody
		.getStatements()
		.findIndex(statement => statement.getText().startsWith("const response = new network.Response("));
	createResponseBody.insertStatements(
		updatedResponseStatementIndex + 1,
		`
		if (fulfilledSetCookieHeaders.length)
			response.setRawResponseHeaders(responseHeaders);
	`,
	);
}
