import type { Project, SourceFile } from "ts-morph";

function applyReplacements(sourceFile: SourceFile, replacements: Array<[string, string]>) {
	let text = sourceFile.getText();
	for (const [searchValue, replaceValue] of replacements) text = text.split(searchValue).join(replaceValue);
	sourceFile.replaceWithText(text);
}

// ----------------------
// Patchright CLI Aliases
// ----------------------
export function patchCliAlias(project: Project) {
	// --------------
	// cli/program.ts
	// --------------
	const cliProgramSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/cli/program.ts");
	applyReplacements(cliProgramSourceFile, [
		[
			"ensure browsers necessary for this version of Playwright are installed",
			"ensure browsers necessary for this version of Patchright are installed",
		],
		[
			"prints list of browsers from all playwright installations",
			"prints list of browsers from all patchright installations",
		],
		[
			"Removes browsers used by this installation of Playwright from the system (chromium, firefox, webkit, ffmpeg). This does not include branded channels.",
			"Removes browsers used by this installation of Patchright from the system (chromium, firefox, webkit, ffmpeg). This does not include branded channels.",
		],
		[
			"Removes all browsers used by any Playwright installation from the system.",
			"Removes all browsers used by any Patchright installation from the system.",
		],
		[
			"timeout for Playwright actions in milliseconds, no timeout by default",
			"timeout for Patchright actions in milliseconds, no timeout by default",
		],
		["run playwright cli commands from terminal", "run patchright cli commands from terminal"],
		["run the Playwright MCP server", "run the Patchright MCP server"],
		["return `playwright`;", "return `patchright`;"],
		["return `${packageManagerCommand} playwright`;", "return `${packageManagerCommand} patchright`;"],
	]);

	// ---------------------
	// cli/installActions.ts
	// ---------------------
	const installActionsSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/cli/installActions.ts");
	applyReplacements(installActionsSourceFile, [
		["Playwright version:", "Patchright version:"],
		[
			"WARNING: It looks like you are running 'npx playwright install' without first",
			"WARNING: It looks like you are running 'npx patchright install' without first",
		],
		["then run Playwright's install command:", "then run Patchright's install command:"],
		["    npx playwright install", "    npx patchright install"],
		[
			"If your project does not yet depend on Playwright, first install the",
			"If your project does not yet depend on Patchright, first install the",
		],
		[
			"then run Playwright's install command to download the browsers:",
			"then run Patchright's install command to download the browsers:",
		],
		["    npm install @playwright/test", "    npm install -D patchright"],
		["Playwright Host validation warning", "Patchright Host validation warning"],
		[
			"Successfully uninstalled Playwright browsers for the current Playwright installation.",
			"Successfully uninstalled Patchright browsers for the current Patchright installation.",
		],
		[
			"used by other Playwright installations.\\nTo uninstall Playwright browsers for all installations, re-run with --all flag.",
			"used by other Patchright installations.\\nTo uninstall Patchright browsers for all installations, re-run with --all flag.",
		],
	]);

	// --------------------------
	// cli/programWithTestStub.ts
	// --------------------------
	const cliProgramWithTestStubSourceFile = project.addSourceFileAtPath(
		"packages/playwright-core/src/cli/programWithTestStub.ts",
	);
	applyReplacements(cliProgramWithTestStubSourceFile, [
		["yarn playwright", "yarn patchright"],
		["pnpm exec playwright", "pnpm exec patchright"],
		["npx playwright", "npx patchright"],
		["Run tests with Playwright Test.", "Run tests with Patchright Test."],
		["Show Playwright Test HTML report.", "Show Patchright Test HTML report."],
		["Merge Playwright Test Blob reports", "Merge Patchright Test Blob reports"],
	]);

	// -----------------
	// MCP and CLI Tools
	// -----------------
	for (const filePath of [
		"packages/playwright-core/src/tools/cli-client/output.ts",
		"packages/playwright-core/src/tools/cli-client/program.ts",
		"packages/playwright-core/src/tools/cli-client/session.ts",
		"packages/playwright-core/src/tools/cli-daemon/helpGenerator.ts",
		"packages/playwright-core/src/tools/cli-daemon/program.ts",
		"packages/playwright-core/src/tools/mcp/browserFactory.ts",
		"packages/playwright-core/src/tools/mcp/program.ts",
		"packages/playwright-core/src/tools/trace/traceActions.ts",
		"packages/playwright-core/src/tools/trace/traceCli.ts",
		"packages/playwright-core/src/tools/trace/traceUtils.ts",
		"packages/playwright-core/src/tools/utils/browserErrors.ts",
		"packages/playwright-core/src/tools/utils/installSkills.ts",
		"packages/playwright/src/mcp/test/browserBackend.ts",
		"packages/playwright/src/program.ts",
	]) {
		applyReplacements(project.addSourceFileAtPath(filePath), [
			["playwright-cli", "patchright-cli"],
			// Keep the output folder of the CLI.
			[".patchright-cli", ".playwright-cli"],
			["npx @playwright/mcp install-browser", "npx patchright install"],
			["npx playwright", "npx patchright"],
			["run playwright mcp commands from terminal", "run patchright mcp commands from terminal"],
			["Playwright MCP session", "Patchright MCP session"],
			["name: 'Playwright',", "name: 'Patchright',"],
			["nameInConfig: 'playwright',", "nameInConfig: 'patchright',"],
		]);
	}

	// --------------------------
	// sserver/android/android.ts
	// --------------------------
	const androidServerSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/android/android.ts");
	applyReplacements(androidServerSourceFile, [["playwright install android", "patchright install android"]]);

	// ------------------------
	// server/registry/index.ts
	// ------------------------
	const serverRegistrySourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/registry/index.ts");
	applyReplacements(serverRegistrySourceFile, [
		[
			"Looks like ${sdkLanguage === 'javascript' ? 'Playwright Test or ' : ''}Playwright was just updated to ${preferredDockerVersion.driverVersion}.",
			"Looks like ${sdkLanguage === 'javascript' ? 'Patchright Test or ' : ''}Patchright was just updated to ${preferredDockerVersion.driverVersion}.",
		],
		[
			"Looks like ${sdkLanguage === 'javascript' ? 'Playwright Test or ' : ''}Playwright was just installed or updated.",
			"Looks like ${sdkLanguage === 'javascript' ? 'Patchright Test or ' : ''}Patchright was just installed or updated.",
		],
		["<3 Playwright Team", "<3 Patchright Team"],
		[
			"ERROR: Playwright does not support installing ${executable.name}",
			"ERROR: Patchright does not support installing ${executable.name}",
		],
		[
			"wait a few minutes if other Playwright is installing browsers in parallel",
			"wait a few minutes if other Patchright is installing browsers in parallel",
		],
		[
			"ERROR: Playwright does not support ${descriptor.name} on ${hostPlatform}",
			"ERROR: Patchright does not support ${descriptor.name} on ${hostPlatform}",
		],
		[
			"BEWARE: your OS is not officially supported by Playwright; downloading fallback build for ${hostPlatform}.",
			"BEWARE: your OS is not officially supported by Patchright; downloading fallback build for ${hostPlatform}.",
		],
		["::warning title=Playwright::${message}", "::warning title=Patchright::${message}"],
		["return `playwright ${parameters}`;", "return `patchright ${parameters}`;"],
	]);
}
