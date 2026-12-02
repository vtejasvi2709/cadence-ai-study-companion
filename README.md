# Cadence — Multimodal AI Study Companion

Cadence is a multimodal AI study companion and Pomodoro focus tutor designed for natural, distraction-free learning across voice, text, documents, and visual diagrams.

**Live Deployment:** [https://cadence-26.ai.studio](https://cadence-26.ai.studio)

---

## Key Features

- **Hands-Free Multilingual Voice Interaction (Live Talk):** Real-time voice-turn study conversations with silence detection and natural spoken replies across English, Telugu, Tamil, Hindi, Kannada, Malayalam, and more.
- **Selective Paragraph-Level Audio Playback:** Click to listen to full responses or individual paragraphs with locked **Female (Kore)** and **Male (Charon)** voices, play/pause/seek scrubbing, and cross-turn voice persistence.
- **Client-Side Document & Multimodal Parsing:** Upload and analyze `.docx`, `.doc`, `.pptx`, `.ppt`, `.pdf`, `.txt`, `.md`, images, and audio recordings directly inside study sessions.
- **Mermaid & SVG Visual Flowcharts with PNG Export:** Automatic rendering of interactive Mermaid flowcharts and custom vector study diagrams with conversational follow-up editing and one-click PNG download.
- **Pomodoro Focus Timer & Break Check-Ins:** Built-in Focus, Short Break, and Long Break phases with customizable durations, quick demo mode, inactivity nudges, energy-level adaptation, and automatic break review quizzes.
- **AES-GCM Encrypted Memory & Cloud Sync:** Browser-local AES-GCM encryption (via Web Crypto + IndexedDB keystore) for long-term study memory and drafts, paired with Firebase Auth & Cloud Firestore session history sync, plus persistent Light/Dark theme support.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS
- **Backend:** Node.js, Express (`server.ts`)
- **AI & Multimodal:** Google Gemini API (`@google/genai`)
- **Auth & Persistence:** Firebase Authentication, Cloud Firestore (with hardened `firestore.rules` & `firestore.rules.test.ts`), Web Crypto API (AES-GCM)

---

## Local Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Set `GEMINI_API_KEY` (and `APP_URL` if needed) in `.env`.

3. **Start the development server:**
   ```bash
   npm run dev
   ```
   The app and API server run together on [http://localhost:3000](http://localhost:3000).

4. **Type-check and build for production:**
   ```bash
   npm run lint
   npm run build
   ```
