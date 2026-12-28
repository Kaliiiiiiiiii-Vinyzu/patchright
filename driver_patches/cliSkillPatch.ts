import fs from "node:fs/promises";

const SKILLS_PATH = "packages/playwright-core/src/tools/skills";

const PATCHRIGHT_SECTION = `## Patchright differences

* The browser is headed by default, because websites can detect headless browsers. Set \`PLAYWRIGHT_MCP_HEADLESS=true\` to run headless.
* \`eval\` runs in an isolated world and can not access JavaScript variables of the page. Use \`patchright-cli eval --main-world "() => window.myVariable"\` to access them, but only when needed, because the page can detect it.
* \`console\` only reports browser messages such as failed resource loads, not the console calls and uncaught errors of the page.
* \`highlight\` and \`video-start --cursor\` add elements to the page, which it can detect.
`;

// ---------------------------
// tools/skills/playwright-cli
// ---------------------------
export async function patchCliSkill() {
	const skillPath = `${SKILLS_PATH}/patchright-cli`;
	await fs.rename(`${SKILLS_PATH}/playwright-cli`, skillPath);

	for (const fileName of await fs.readdir(skillPath, { recursive: true })) {
		if (!fileName.endsWith(".md")) continue;
		const content = await fs.readFile(`${skillPath}/${fileName}`, "utf8");
		await fs.writeFile(
			`${skillPath}/${fileName}`,
			// Keep the output folder of the CLI.
			content.replace(/(?<!\.)playwright-cli/g, "patchright-cli"),
		);
	}

	const skill = await fs.readFile(`${skillPath}/SKILL.md`, "utf8");
	await fs.writeFile(
		`${skillPath}/SKILL.md`,
		skill
			.replace("Automate browser interactions,", "Automate browser interactions undetected with Patchright,")
			.replace(/npx (--no-install )?playwright/g, "npx $1patchright")
			.replace("It needs Playwright 1.59", "It needs Patchright 1.59")
			.replace("@playwright/cli@latest", "patchright@latest")
			.replace("## Commands\n", `${PATCHRIGHT_SECTION}\n## Commands\n`),
	);
}
