import { test } from "vitest";
import { goldenFile } from "../testing/golden";
import { parseListing } from "./files";

const golden = goldenFile(`${__dirname}/listing.golden.json`);

test("directory listings from stat and from ls", () => {
	const stat = [
		"regular file\t120\t1700000000\t644\t/srv/b.txt",
		"directory\t4096\t1700000100\t755\t/srv/zeta",
		"symbolic link\t7\t1700000200\t777\t/srv/link",
		"regular empty file\t0\t\t600\t/srv/a",
		"socket\tx\tnope\t\t/srv/sock",
		"directory\t4096\t1700000300\t700\t/srv/Alpha",
		"fifo\t0\t1\t644\t/srv/with\ttab",
		"directory\t1\t2\t3\t",
		"\t1\t2\t3\t/srv/untyped",
		"regular file",
		"",
	].join("\n");
	golden("stat", parseListing(stat));
	golden("ls", parseListing("__LS__\nz\ny/\nA/\nb\n\n.hidden\n"));
	golden("empty", [parseListing(""), parseListing("__LS__\n")]);
});
