import {
  GitHubIcon,
  LinkedInIcon,
  XIcon,
  MediumIcon,
  TelegramIcon,
  FacebookIcon,
  InstagramIcon,
  YoutubeIcon,
  WhatsAppIcon,
} from "@/components/icons";
import { type ResumeData } from "@/lib/data";
import type { SocialNetwork } from "@/lib/resume-schema";

/**
 * Map of social platform names to their icon components. Typed against the
 * schema's network list, so a network added there without an icon here fails
 * the type check.
 */
const iconMap: Record<SocialNetwork, React.ComponentType<{ className?: string }>> = {
  WhatsApp: WhatsAppIcon,
  Telegram: TelegramIcon,
  LinkedIn: LinkedInIcon,
  X: XIcon,
  Medium: MediumIcon,
  GitHub: GitHubIcon,
  Youtube: YoutubeIcon,
  Facebook: FacebookIcon,
  Instagram: InstagramIcon,
};

/**
 * Enhanced resume data type with icon components
 */
export type ResumeDataWithIcons = Omit<ResumeData, "contact"> & {
  contact: Omit<ResumeData["contact"], "social"> & {
    social: Array<
      ResumeData["contact"]["social"][number] & {
        icon: React.ComponentType<{ className?: string }>;
      }
    >;
  };
};

/**
 * Client-side helper to add icon components to resume data
 * This is necessary because React components cannot be serialized
 */
export function addIconsToResumeData(data: ResumeData): ResumeDataWithIcons {
  return {
    ...data,
    contact: {
      ...data.contact,
      social: data.contact.social.map((social) => ({
        ...social,
        icon: iconMap[social.name],
      })),
    },
  };
}
