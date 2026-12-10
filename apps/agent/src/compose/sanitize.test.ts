import { test } from "vitest";
import { goldenFile } from "../testing/golden";
import { sanitizeCommand } from "./command";

const golden = goldenFile(`${__dirname}/sanitize.golden.json`);

const INPUTS = [
	"compose up -d",
	"  docker compose -p app up -d  ",
	'docker   compose -f "a b.yml" up',
	'compose "-p" "x"',
	"compose up && docker compose logs",
	"compose up && docker-compose ps",
	"compose up &&docker compose ps",
	"compose up && docker  compose ps",
	"compose up && rm -rf /",
	"compose up & rm",
	"compose up &&& docker compose ps",
	"compose up&&docker compose ps &&  docker compose top",
	"&& docker compose ps",
	"compose up &&",
	"compose up; rm -rf /",
	"compose up | tee",
	"compose up $(id)",
	"compose up `id`",
	"compose up > /etc/x",
	"compose up\nrm",
	"dockercompose up",
	"docker\tcompose up",
	"",
];

test("custom compose commands", () => {
	golden(
		"sanitized",
		INPUTS.map((input) => {
			try {
				return [input, sanitizeCommand(input)];
			} catch (error) {
				return [input, `refused: ${(error as Error).message}`];
			}
		}),
	);
});
