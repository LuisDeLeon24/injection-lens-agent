import { useEffect, useRef, useState } from "react";
import { Icon, LensMark } from "./Icons";
import { ThemeToggle } from "./ThemeToggle";

const mainLinks = [
  ["top", "Overview"], ["demo", "Demo"], ["dashboard", "Dashboard"],
  ["scanner", "Scanner"], ["results", "Results"],
];
const tools = [
  ["fetch", "Guarded fetch"], ["ctf", "CTF playground"], ["rag", "RAG scan"],
  ["documents", "Documents"], ["actions", "Action guard"], ["traces", "Traces"],
  ["corpus", "Corpus"], ["leaderboard", "Leaderboard"],
];

export function LensHeader() {
  const [current, setCurrent] = useState("top");
  const [open, setOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>("main section[id]"));
    function trackSection() {
      const section = sections.filter(item => item.getBoundingClientRect().top <= 150).pop();
      setCurrent(section?.id ?? "top");
    }
    trackSection();
    window.addEventListener("scroll", trackSection, { passive: true });
    return () => window.removeEventListener("scroll", trackSection);
  }, []);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: Event) {
      if (!nav.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [open]);

  function link([id, title]: string[]) {
    return (
      <a key={id} href={`#${id}`} aria-current={current === id ? "location" : undefined}
        onClick={() => setOpen(false)}>{title}</a>
    );
  }

  return (
    <header className="site-header">
      <div className="shell header-inner">
        <a href="#top" className="brand"><LensMark />Injection Lens</a>
        <nav ref={nav} aria-label="Main" className="site-nav" onKeyDown={event => {
          if (event.key === "Escape" && open) {
            setOpen(false);
            toggle.current?.focus();
          }
        }}>
          {mainLinks.map(link)}
          <button type="button" className="menu-toggle" ref={toggle} aria-expanded={open}
            aria-label="Navigation and tools" aria-controls="more-links"
            onClick={() => setOpen(!open)}>
            <span>Tools <Icon name="down" size={14} /></span>
            <span><Icon name={open ? "close" : "menu"} /></span>
          </button>
          <div className="more-links" id="more-links" hidden={!open}>
            <div className="mobile-links">{mainLinks.map(link)}</div>
            {tools.map(link)}
          </div>
        </nav>
        <div className="header-links">
          <a href="https://github.com/LuisDeLeon24/injection-lens-agent">GitHub <Icon name="external" size={15} /></a>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
