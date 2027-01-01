"use client";

import React, { useEffect, useSyncExternalStore } from "react";
import Script from "next/script";

type ChatbotLifecycle = "idle" | "ready" | "unconfigured";

let lifecycle: Exclude<ChatbotLifecycle, "unconfigured"> = "idle";
const listeners = new Set<() => void>();

function subscribeChatbot(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function getChatbotSnapshot(): Exclude<ChatbotLifecycle, "unconfigured"> {
  return lifecycle;
}

function getServerChatbotSnapshot(): Exclude<ChatbotLifecycle, "unconfigured"> {
  return "idle";
}

function initChatbot(chatflowid: string, apiHost: string): void {
  if (lifecycle === "ready") return;
  if (typeof window === "undefined" || !window.Chatbot) return;
  lifecycle = "ready";
  window.Chatbot.init({
    chatflowid,
    apiHost,
    theme: {
      button: {
        backgroundColor: "#000000",
        right: 15,
        bottom: 16,
        size: "medium",
        iconColor: "white",
        dragAndDrop: true,
        customIconSrc:
          "https://raw.githubusercontent.com/AsharibAli/project-images/main/logo.png",
        autoWindowOpen: {
          autoOpen: false,
          openDelay: 5,
          autoOpenOnMobile: false,
        },
      },
      tooltip: {
        showTooltip: false,
        tooltipMessage: "Ask my assistant",
        tooltipBackgroundColor: "white",
        tooltipTextColor: "black",
        tooltipFontSize: 16,
      },
      chatWindow: {
        showTitle: true,
        title: "🤖 Asharib Assistant 👈",
        welcomeMessage:
          "Hi, I'm Asharib's assistant. Ask me about projects, experience, achievements, or ways to connect.",
        errorMessage:
          "We could not load the chat right now. Please try again in a moment.",
        backgroundColor: "#f7f3ef",
        height: 600,
        width: 400,
        fontSize: 16,
        poweredByTextColor: "#000000",
        botMessage: {
          backgroundColor: "#efebe6",
          textColor: "#000000",
          showAvatar: true,
          avatarSrc:
            "https://raw.githubusercontent.com/AsharibAli/project-images/main/profile1.jpg",
        },
        userMessage: {
          backgroundColor: "#000000",
          textColor: "#ffffff",
          showAvatar: true,
          avatarSrc:
            "https://raw.githubusercontent.com/AsharibAli/project-images/main/usericon.png",
        },
        textInput: {
          placeholder: "Type your question",
          backgroundColor: "#ffffff",
          textColor: "#303235",
          sendButtonColor: "#000000",
          maxChars: 100,
          maxCharsWarningMessage:
            "You exceeded the characters limit. Please input less than 100 characters.",
          autoFocus: true,
          sendMessageSound: true,
          receiveMessageSound: true,
        },
        feedback: {
          color: "#000000",
        },
        dateTimeToggle: {
          date: true,
          time: true,
        },
        footer: {
          textColor: "#000000",
          text: "Build with ❤️ by",
          company: "Asharib Ali",
          companyLink: "https://github.com/AsharibAli/",
        },
      },
    },
  });
  listeners.forEach((listener) => listener());
}

const AsharibAssistant = () => {
  const chatflowid = process.env.NEXT_PUBLIC_CHATFLOW_ID?.trim() ?? "";
  const apiHost = process.env.NEXT_PUBLIC_API_HOST?.trim() ?? "";
  const configured = Boolean(chatflowid && apiHost);

  const readyState = useSyncExternalStore(
    subscribeChatbot,
    getChatbotSnapshot,
    getServerChatbotSnapshot,
  );
  const status: ChatbotLifecycle = configured ? readyState : "unconfigured";

  useEffect(() => {
    if (configured) initChatbot(chatflowid, apiHost);
  }, [configured, chatflowid, apiHost]);

  if (!configured) return null;

  return (
    <div className="m-0" data-chatbot-state={status}>
      <Script
        src="https://cdn.jsdelivr.net/npm/flowise-embed@latest/dist/web.js"
        type="module"
        strategy="lazyOnload"
        onLoad={() => initChatbot(chatflowid, apiHost)}
      />
    </div>
  );
};

export default AsharibAssistant;
