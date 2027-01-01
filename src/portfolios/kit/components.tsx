"use client";

import type { AnchorHTMLAttributes, ComponentType, ReactNode, SVGProps } from "react";
import { Globe, Link2, Mail } from "lucide-react";

import {
  FacebookIcon,
  GitHubIcon,
  InstagramIcon,
  LinkedInIcon,
  MediumIcon,
  TelegramIcon,
  WhatsAppIcon,
  XIcon,
  YoutubeIcon,
} from "@/components/icons";

import type { Social, SocialKey } from "./profile";

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

const SOCIAL_ICONS: Record<SocialKey, IconComponent> = {
  whatsapp: WhatsAppIcon,
  telegram: TelegramIcon,
  linkedin: LinkedInIcon,
  x: XIcon,
  medium: MediumIcon,
  github: GitHubIcon,
  youtube: YoutubeIcon,
  facebook: FacebookIcon,
  instagram: InstagramIcon,
  other: Link2 as unknown as IconComponent,
};

interface SocialIconProps extends SVGProps<SVGSVGElement> {
  /** A social from `profile.socials`, or just its key. */
  social: Social | SocialKey;
}

/**
 * Brand glyph for a social network (uses `currentColor`). Decorative by
 * default — give the surrounding link an accessible name.
 */
export function SocialIcon({ social, ...props }: SocialIconProps) {
  const key = typeof social === "string" ? social : social.key;
  const Icon = SOCIAL_ICONS[key] ?? SOCIAL_ICONS.other;
  return <Icon aria-hidden focusable={false} {...props} />;
}

/** Mail and website glyphs, matching the social icon API. */
export function MailGlyph(props: SVGProps<SVGSVGElement>) {
  return <Mail aria-hidden focusable={false} {...(props as object)} />;
}

export function WebsiteGlyph(props: SVGProps<SVGSVGElement>) {
  return <Globe aria-hidden focusable={false} {...(props as object)} />;
}

interface ExternalLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "target" | "rel"> {
  href: string;
  children: ReactNode;
}

/**
 * A link that opens in a new tab, safely (`noopener noreferrer`), and tells
 * screen-reader users so. Use for every off-site URL from the data.
 */
export function ExternalLink({ href, children, ...props }: ExternalLinkProps) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
      {children}
      {props["aria-label"] ? null : <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}

/** Hidden visually, still announced by screen readers. */
export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>;
}
