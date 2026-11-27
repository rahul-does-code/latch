import { createRoot } from "react-dom/client";
import { LatchApp } from "@/components/latch/app";
import { pinToViewport } from "@/lib/viewport";
import "./styles.css";

pinToViewport();
createRoot(document.getElementById("root")!).render(<LatchApp />);
