import { test } from "vitest";
import { goldenFile } from "../../testing/golden";
import { defaultMiddlewares, mainTraefikConfig, toYaml } from "./config";

const golden = goldenFile(`${__dirname}/mainConfig.golden.json`);

test("the main config written to a new host", () => {
	for (const swarm of [true, false]) {
		for (const dashboard of [true, false]) {
			golden(
				`main-${swarm ? "swarm" : "worker"}-${dashboard ? "dashboard" : "plain"}`,
				toYaml(mainTraefikConfig(swarm, dashboard)),
			);
		}
	}
	golden("main-default", toYaml(mainTraefikConfig(true)));
	golden("middlewares", toYaml(defaultMiddlewares()));
});
