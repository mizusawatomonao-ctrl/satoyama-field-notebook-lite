import { loopbackServer, origin, port, readAssets } from "./loopback.mjs";

const directory = new URL("./dist-basic/", import.meta.url);
const server = loopbackServer(readAssets(directory));
server.on("error", error => {
  console.error("森の手帖の起動に失敗しました", error.code);
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => console.log("森の手帖 " + origin + "/"));
