import { test } from "vitest";
import { goldenFile } from "../testing/golden";
import { monitoringServiceSpec } from "./monitoring";

const golden = goldenFile(`${__dirname}/monitoringSpec.golden.json`);

test("collector service specs", () => {
	const config = { server: { refreshRate: 30 }, containers: ["*"] };
	golden("specs", [
		monitoringServiceSpec({
			isLocal: false,
			port: 4500,
			metricsConfig: config,
		}),
		monitoringServiceSpec({
			isLocal: true,
			port: 4501,
			metricsConfig: config,
			publish: true,
			image: "img:1",
			name: "collector",
		}),
		monitoringServiceSpec({
			isLocal: true,
			port: 4502,
			metricsConfig: null,
			publish: false,
		}),
		monitoringServiceSpec({
			isLocal: false,
			port: 4503,
			metricsConfig: {},
			publish: true,
		}),
	]);
});
