"use client";

import { Icon } from "./Icons";

export function ThemeToggle() {
  function toggle() {
    const next = document.documentElement.classList.contains("dark") ? "light" : "dark";
    document.documentElement.classList.toggle("dark", next === "dark");
    localStorage.setItem("theme", next);
  }

  return (
    <button
      type="button"
      data-testid="theme-toggle"
      onClick={toggle}
      className="icon-button"
      aria-label="Toggle color theme"
    >
      <span className="theme-label-light"><Icon name="moon" /></span>
      <span className="theme-label-dark"><Icon name="sun" /></span>
    </button>
  );
}
