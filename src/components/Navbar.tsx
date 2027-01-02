"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ModeToggle } from "./Theming/mode-toggle";
import { GitHubLogoIcon } from "@radix-ui/react-icons";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "./ui/button";
import Contributors from "./Contributors";
import { Badge } from "./ui/badge";
import { useTheme } from "next-themes";
import packageJson from "../../package.json";

// showFilterGenerator: the landing page links to the Filter Generator.
const Navbar = ({ showFilterGenerator = false }: { showFilterGenerator?: boolean }) => {
  const { theme, setTheme, systemTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  // To prevent hydration mismatch, we wait until the component is mounted
  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) {
    return null; // Avoid rendering until the component is mounted
  }

  // Determine the current theme (dark/light)
  const currentTheme = theme === "system" ? systemTheme : theme;

  return (
    <div>
      <div className="top-0 md:left-0 md:right-0 flex backdrop-blur-sm justify-center py-[10px] border-b border-g items-center font-bold z-50">
        <div className="stream-nav flex w-full max-w-screen mx-2 md:mx-4 justify-between items-center">
          <div className="flex flex-row gap-2 items-center group">
            <Link href="/">
              <div className="font-rancho font-bold text-2xl duration-300 bg-gradient-to-r from-pink-500 via-purple-500 to-blue-500 text-transparent bg-clip-text ">
                Chords
              </div>
            </Link>
            <Badge
              variant={"outline"}
              className="font-poppins tracking-wider font-medium h-fit rounded border-purple-500/50 bg-purple-500/10 text-purple-600 dark:text-purple-300"
            >
              v{packageJson.version}
            </Badge>
          </div>
          <div className="flex gap-0 md:gap-2 items-center">
            {showFilterGenerator && (
              <Link href="/filter-generator">
                <Button variant={"ghost"} size={"sm"} className="gap-2 font-medium" aria-label="Filter Generator">
                  <SlidersHorizontal width={20} height={20} />
                  <span className="hidden sm:inline">Filter Generator</span>
                </Button>
              </Link>
            )}
            <ModeToggle />
            <Link
              href="https://github.com/upsidedownlabs/Chords-Web"
              target="__blank"
            >
              <Button variant={"ghost"} size={"sm"} aria-label="Chords Web on GitHub">
                <GitHubLogoIcon width={24} height={24} />
              </Button>
            </Link>
            <Contributors />
          </div>
        </div>
      </div>
    </div>
  );
};

export default Navbar;
