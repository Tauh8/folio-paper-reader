import { createRoot } from "react-dom/client";
import CatalogDesk from "../../app/desk/CatalogDesk";
import "../../app/globals.css";
import "../../app/desk/workspace.css";
import "../../app/desk/studio.css";
import "../../app/desk/research.css";
import "../../app/desk/folio.css";
import "../../app/desk/reading.css";
import "../../app/desk/filing.css";
import "../../app/desk/library-views.css";

import { bootstrap } from "../../app/desk/workspace";
const root = createRoot(document.getElementById("root")!);
function load() {
  root.render(<main className="studio-loading">正在打开本地文献库…</main>);
  void bootstrap()
    .then(() => root.render(<CatalogDesk />))
    .catch(() =>
      root.render(
        <main className="studio-loading" role="alert">
          未能打开本地工作区。请检查本地服务与磁盘空间。
          <button onClick={load}>重新连接</button>
        </main>,
      ),
    );
}
load();
