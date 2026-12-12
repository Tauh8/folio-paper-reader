import { createRoot } from "react-dom/client";
import CatalogDesk from "../../app/desk/CatalogDesk";
import "../../app/globals.css";
import "../../app/desk/workspace.css";

createRoot(document.getElementById("root")!).render(<CatalogDesk />);
