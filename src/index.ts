import { DurableObject } from "cloudflare:workers";
import { getRandomWords } from "./words";

export interface Env {
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface Player {
  id: string;
  name: string;
  avatar: number;
  score: number;
  hasGuessedCorrectly: boolean;
}

interface GameState {
  phase: "lobby" | "picking" | "drawing" | "roundEnd" | "gameEnd";
  players: Player[];
  currentDrawerIndex: number;
  currentWord: string;
  wordChoices: string[];
  roundNumber: number;
  maxRounds: number;
  roundTimeLeft: number;
  usedWords: string[];
  drawingData: any[];
  hintsRevealed: number[];
  roundStartTime: number;
}

type ClientMessage =
  | { type: "join"; name: string; avatar: number }
  | { type: "chat"; message: string }
  | { type: "draw"; data: any }
  | { type: "clearCanvas" }
  | { type: "pickWord"; word: string }
  | { type: "startGame" }
  | { type: "undo" };

type ServerMessage =
  | { type: "gameState"; state: SanitizedGameState }
  | { type: "chat"; playerId: string; playerName: string; message: string }
  | { type: "systemMessage"; message: string; style?: string }
  | { type: "draw"; data: any }
  | { type: "clearCanvas" }
  | { type: "correctGuess"; playerId: string; playerName: string }
  | { type: "wordReveal"; word: string }
  | { type: "pickWord"; words: string[] }
  | { type: "timerUpdate"; timeLeft: number }
  | { type: "hintUpdate"; hint: string }
  | { type: "undo" }
  | { type: "playerJoined"; player: Player }
  | { type: "playerLeft"; playerId: string }
  | { type: "roundScores"; scores: { id: string; name: string; roundScore: number; totalScore: number }[] }
  | { type: "assignId"; id: string };

interface SanitizedGameState {
  phase: string;
  players: Player[];
  currentDrawerIndex: number;
  currentWord: string; // masked for non-drawers
  roundNumber: number;
  maxRounds: number;
  roundTimeLeft: number;
  drawingData: any[];
}

// ─── Worker Entry ────────────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket endpoint: /ws?room=ROOM_ID
    if (url.pathname === "/ws") {
      const roomId = url.searchParams.get("room") || "default";
      const upgradeHeader = request.headers.get("Upgrade");
      if (!upgradeHeader || upgradeHeader !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      const id = env.GAME_ROOM.idFromName(roomId);
      const stub = env.GAME_ROOM.get(id);
      return stub.fetch(request);
    }

    // API: create room
    if (url.pathname === "/api/create-room") {
      const roomId = crypto.randomUUID().slice(0, 8);
      return Response.json({ roomId });
    }

    // Everything else is handled by the static assets (public/)
    return new Response("Not found", { status: 404 });
  },
};

// ─── Durable Object: GameRoom ────────────────────────────────────────────────

const ROUND_DURATION = 80; // seconds
const MAX_ROUNDS = 3;
const PICK_TIMEOUT = 15; // seconds
const ROUND_END_DELAY = 5; // seconds

export class GameRoom extends DurableObject<Env> {
  private state: GameState;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.state = {
      phase: "lobby",
      players: [],
      currentDrawerIndex: -1,
      currentWord: "",
      wordChoices: [],
      roundNumber: 0,
      maxRounds: MAX_ROUNDS,
      roundTimeLeft: ROUND_DURATION,
      usedWords: [],
      drawingData: [],
      hintsRevealed: [],
      roundStartTime: 0,
    };

    // Restore state from hibernation
    for (const ws of this.ctx.getWebSockets()) {
      // WebSockets survive hibernation, state is restored via attachments
    }
    this.restoreStateFromStorage();
  }

  private async restoreStateFromStorage() {
    const stored = await this.ctx.storage.get<GameState>("gameState");
    if (stored) {
      this.state = stored;
    }
  }

  private async saveState() {
    await this.ctx.storage.put("gameState", this.state);
  }

  async fetch(request: Request): Promise<Response> {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const playerId = crypto.randomUUID().slice(0, 8);
    this.ctx.acceptWebSocket(server, [playerId]);
    // Send the player their assigned ID
    server.send(JSON.stringify({ type: "assignId", id: playerId }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;
    const tags = this.ctx.getTags(ws);
    const playerId = tags[0];

    try {
      const msg: ClientMessage = JSON.parse(message);
      await this.handleMessage(ws, playerId, msg);
    } catch (e) {
      console.error("Error handling message:", e);
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean) {
    const tags = this.ctx.getTags(ws);
    const playerId = tags[0];
    ws.close(code, reason);

    // Remove player
    const playerIndex = this.state.players.findIndex(p => p.id === playerId);
    if (playerIndex === -1) return;

    const player = this.state.players[playerIndex];
    this.state.players.splice(playerIndex, 1);

    this.broadcast({ type: "playerLeft", playerId });
    this.broadcastSystem(`${player.name} left the game`);

    // If we're in a game and the drawer left, skip to next turn
    if (this.state.phase === "drawing" || this.state.phase === "picking") {
      if (this.state.currentDrawerIndex >= this.state.players.length) {
        this.state.currentDrawerIndex = 0;
      }
      if (this.state.players.length < 2) {
        this.state.phase = "lobby";
        this.state.roundNumber = 0;
        this.broadcastSystem("Not enough players. Returning to lobby.");
      } else {
        await this.startNextTurn();
      }
    }

    this.broadcastGameState();
    await this.saveState();
  }

  async webSocketError(ws: WebSocket, error: unknown) {
    console.error("WebSocket error:", error);
  }

  // ─── Message Handler ─────────────────────────────────────────────────────

  private async handleMessage(ws: WebSocket, playerId: string, msg: ClientMessage) {
    switch (msg.type) {
      case "join": {
        // Check if player already exists (reconnect)
        const existing = this.state.players.find(p => p.id === playerId);
        if (existing) {
          existing.name = msg.name;
          existing.avatar = msg.avatar;
        } else {
          this.state.players.push({
            id: playerId,
            name: msg.name,
            avatar: msg.avatar,
            score: 0,
            hasGuessedCorrectly: false,
          });
        }

        const player = this.state.players.find(p => p.id === playerId)!;
        this.broadcast({ type: "playerJoined", player });
        this.broadcastSystem(`${msg.name} joined the game!`, "join");
        this.broadcastGameState();
        await this.saveState();
        break;
      }

      case "chat": {
        const player = this.state.players.find(p => p.id === playerId);
        if (!player) return;

        // Check if this is a correct guess
        if (this.state.phase === "drawing" && !player.hasGuessedCorrectly) {
          const currentDrawer = this.state.players[this.state.currentDrawerIndex];
          if (currentDrawer && currentDrawer.id !== playerId) {
            const guess = msg.message.trim().toLowerCase();
            const word = this.state.currentWord.toLowerCase();

            if (guess === word) {
              player.hasGuessedCorrectly = true;

              // Calculate score based on time remaining
              const elapsed = Date.now() / 1000 - this.state.roundStartTime;
              const timeRatio = Math.max(0, 1 - elapsed / ROUND_DURATION);
              const guessScore = Math.round(100 + 400 * timeRatio);
              player.score += guessScore;

              // Give drawer points too
              currentDrawer.score += 50;

              this.broadcast({
                type: "correctGuess",
                playerId: player.id,
                playerName: player.name,
              });
              this.broadcastSystem(`${player.name} guessed the word! (+${guessScore})`, "correct");

              // Check if everyone has guessed
              const nonDrawers = this.state.players.filter(
                p => p.id !== currentDrawer.id
              );
              const allGuessed = nonDrawers.every(p => p.hasGuessedCorrectly);
              if (allGuessed) {
                await this.endRound();
              }

              this.broadcastGameState();
              await this.saveState();
              return;
            }

            // Close guess hint
            if (this.isCloseGuess(guess, word)) {
              ws.send(JSON.stringify({
                type: "systemMessage",
                message: `"${msg.message}" is close!`,
                style: "close",
              }));
            }
          }
        }

        // Regular chat message (don't send if player is drawer during drawing phase)
        const isDrawer = this.state.phase === "drawing" &&
          this.state.players[this.state.currentDrawerIndex]?.id === playerId;
        if (!isDrawer) {
          this.broadcast({
            type: "chat",
            playerId: player.id,
            playerName: player.name,
            message: msg.message,
          });
        }
        break;
      }

      case "draw": {
        // Only the current drawer can draw
        const drawer = this.state.players[this.state.currentDrawerIndex];
        if (!drawer || drawer.id !== playerId) return;
        if (this.state.phase !== "drawing") return;

        this.state.drawingData.push(msg.data);
        this.broadcastExcept(playerId, { type: "draw", data: msg.data });
        break;
      }

      case "clearCanvas": {
        const drawer2 = this.state.players[this.state.currentDrawerIndex];
        if (!drawer2 || drawer2.id !== playerId) return;
        this.state.drawingData = [];
        this.broadcast({ type: "clearCanvas" });
        break;
      }

      case "undo": {
        const drawer3 = this.state.players[this.state.currentDrawerIndex];
        if (!drawer3 || drawer3.id !== playerId) return;
        // Remove last stroke
        for (let i = this.state.drawingData.length - 1; i >= 0; i--) {
          if (this.state.drawingData[i].type === "end" || this.state.drawingData[i].type === "start") {
            // Find the start of this stroke and remove everything from start to here
            let startIdx = i;
            if (this.state.drawingData[i].type === "end") {
              for (let j = i - 1; j >= 0; j--) {
                if (this.state.drawingData[j].type === "start") {
                  startIdx = j;
                  break;
                }
              }
            }
            this.state.drawingData.splice(startIdx, i - startIdx + 1);
            break;
          }
        }
        this.broadcast({ type: "undo" });
        break;
      }

      case "pickWord": {
        if (this.state.phase !== "picking") return;
        const pickerPlayer = this.state.players[this.state.currentDrawerIndex];
        if (!pickerPlayer || pickerPlayer.id !== playerId) return;
        if (!this.state.wordChoices.includes(msg.word)) return;

        this.state.currentWord = msg.word;
        this.state.usedWords.push(msg.word);
        this.state.phase = "drawing";
        this.state.roundStartTime = Date.now() / 1000;
        this.state.roundTimeLeft = ROUND_DURATION;
        this.state.drawingData = [];
        this.state.hintsRevealed = [];

        // Reset guess status
        this.state.players.forEach(p => { p.hasGuessedCorrectly = false; });

        this.broadcastGameState();
        this.broadcastSystem(`${pickerPlayer.name} is drawing!`);

        // Start the round timer
        await this.ctx.storage.setAlarm(Date.now() + 1000);
        await this.saveState();
        break;
      }

      case "startGame": {
        if (this.state.phase !== "lobby") return;
        if (this.state.players.length < 2) {
          ws.send(JSON.stringify({
            type: "systemMessage",
            message: "Need at least 2 players to start!",
          }));
          return;
        }

        // Reset game
        this.state.roundNumber = 0;
        this.state.currentDrawerIndex = -1;
        this.state.usedWords = [];
        this.state.players.forEach(p => {
          p.score = 0;
          p.hasGuessedCorrectly = false;
        });

        this.broadcastSystem("Game starting!");
        await this.startNextTurn();
        await this.saveState();
        break;
      }
    }
  }

  // ─── Game Logic ──────────────────────────────────────────────────────────

  async alarm() {
    if (this.state.phase === "drawing") {
      this.state.roundTimeLeft--;

      // Reveal hints at certain intervals
      if (this.state.currentWord) {
        const word = this.state.currentWord;
        const totalTime = ROUND_DURATION;
        const elapsed = totalTime - this.state.roundTimeLeft;

        // Reveal hints at 33% and 66% of the time
        const lettersToReveal = Math.floor((elapsed / totalTime) * (word.length * 0.6));
        while (this.state.hintsRevealed.length < lettersToReveal) {
          const availableIndices = [];
          for (let i = 0; i < word.length; i++) {
            if (word[i] !== " " && !this.state.hintsRevealed.includes(i)) {
              availableIndices.push(i);
            }
          }
          if (availableIndices.length === 0) break;
          const idx = availableIndices[Math.floor(Math.random() * availableIndices.length)];
          this.state.hintsRevealed.push(idx);
        }

        // Send hint to all non-drawers
        const hint = this.getHintString();
        this.broadcast({ type: "hintUpdate", hint });
      }

      this.broadcast({ type: "timerUpdate", timeLeft: this.state.roundTimeLeft });

      if (this.state.roundTimeLeft <= 0) {
        await this.endRound();
      } else {
        // Continue timer
        await this.ctx.storage.setAlarm(Date.now() + 1000);
      }
      await this.saveState();
    } else if (this.state.phase === "picking") {
      // Auto-pick if drawer takes too long
      this.state.roundTimeLeft--;
      this.broadcast({ type: "timerUpdate", timeLeft: this.state.roundTimeLeft });

      if (this.state.roundTimeLeft <= 0) {
        // Auto-pick first word
        const word = this.state.wordChoices[0];
        if (word) {
          this.state.currentWord = word;
          this.state.usedWords.push(word);
          this.state.phase = "drawing";
          this.state.roundStartTime = Date.now() / 1000;
          this.state.roundTimeLeft = ROUND_DURATION;
          this.state.drawingData = [];
          this.state.hintsRevealed = [];
          this.state.players.forEach(p => { p.hasGuessedCorrectly = false; });

          const drawer = this.state.players[this.state.currentDrawerIndex];
          this.broadcastGameState();
          this.broadcastSystem(`${drawer?.name || "Drawer"} is drawing! (auto-picked)`);
          await this.ctx.storage.setAlarm(Date.now() + 1000);
        }
      } else {
        await this.ctx.storage.setAlarm(Date.now() + 1000);
      }
      await this.saveState();
    } else if (this.state.phase === "roundEnd") {
      await this.startNextTurn();
      await this.saveState();
    }
  }

  private async endRound() {
    this.state.phase = "roundEnd";

    // Reveal the word
    this.broadcast({ type: "wordReveal", word: this.state.currentWord });
    this.broadcastSystem(`The word was: ${this.state.currentWord}`, "reveal");

    // Send round scores
    const scores = this.state.players.map(p => ({
      id: p.id,
      name: p.name,
      roundScore: p.hasGuessedCorrectly ? 1 : 0,
      totalScore: p.score,
    }));
    this.broadcast({ type: "roundScores", scores });

    this.broadcastGameState();

    // Wait then start next turn
    await this.ctx.storage.setAlarm(Date.now() + ROUND_END_DELAY * 1000);
  }

  private async startNextTurn() {
    if (this.state.players.length < 2) {
      this.state.phase = "lobby";
      this.broadcastGameState();
      return;
    }

    // Move to next drawer
    this.state.currentDrawerIndex++;

    // If we've gone through all players, increment round
    if (this.state.currentDrawerIndex >= this.state.players.length) {
      this.state.currentDrawerIndex = 0;
      this.state.roundNumber++;

      if (this.state.roundNumber >= this.state.maxRounds) {
        // Game over!
        this.state.phase = "gameEnd";
        this.broadcastGameState();

        // Sort by score
        const sorted = [...this.state.players].sort((a, b) => b.score - a.score);
        if (sorted[0]) {
          this.broadcastSystem(`Game Over! ${sorted[0].name} wins with ${sorted[0].score} points!`, "winner");
        }

        // Reset to lobby after delay
        setTimeout(async () => {
          this.state.phase = "lobby";
          this.state.roundNumber = 0;
          this.broadcastGameState();
          await this.saveState();
        }, 10000);
        return;
      }
    }

    if (this.state.roundNumber === 0 && this.state.currentDrawerIndex === 0) {
      this.state.roundNumber = 1;
    }

    // Set up word picking
    const words = getRandomWords(3).filter(w => !this.state.usedWords.includes(w));
    while (words.length < 3) {
      const extra = getRandomWords(1)[0];
      if (!this.state.usedWords.includes(extra) && !words.includes(extra)) {
        words.push(extra);
      }
    }

    this.state.wordChoices = words;
    this.state.phase = "picking";
    this.state.currentWord = "";
    this.state.drawingData = [];
    this.state.hintsRevealed = [];
    this.state.roundTimeLeft = PICK_TIMEOUT;
    this.state.players.forEach(p => { p.hasGuessedCorrectly = false; });

    const drawer = this.state.players[this.state.currentDrawerIndex];
    this.broadcastGameState();

    // Send word choices only to the drawer
    const drawerWs = this.getPlayerWebSocket(drawer.id);
    if (drawerWs) {
      drawerWs.send(JSON.stringify({ type: "pickWord", words }));
    }

    this.broadcastSystem(`${drawer.name}'s turn to draw!`);

    // Start pick timer
    await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private getHintString(): string {
    return this.state.currentWord
      .split("")
      .map((char, i) => {
        if (char === " ") return "  ";
        if (this.state.hintsRevealed.includes(i)) return char;
        return "_";
      })
      .join(" ");
  }

  private isCloseGuess(guess: string, word: string): boolean {
    if (guess.length < 2 || word.length < 2) return false;
    // Levenshtein distance of 1-2
    const d = this.levenshtein(guess, word);
    return d > 0 && d <= 2;
  }

  private levenshtein(a: string, b: string): number {
    const matrix: number[][] = [];
    for (let i = 0; i <= b.length; i++) matrix[i] = [i];
    for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= b.length; i++) {
      for (let j = 1; j <= a.length; j++) {
        if (b[i - 1] === a[j - 1]) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          );
        }
      }
    }
    return matrix[b.length][a.length];
  }

  private getPlayerWebSocket(playerId: string): WebSocket | null {
    const sockets = this.ctx.getWebSockets(playerId);
    return sockets[0] || null;
  }

  private broadcast(msg: ServerMessage) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data);
      } catch (e) { /* connection might be closed */ }
    }
  }

  private broadcastExcept(excludePlayerId: string, msg: ServerMessage) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      const tags = this.ctx.getTags(ws);
      if (tags[0] !== excludePlayerId) {
        try {
          ws.send(data);
        } catch (e) { /* ignore */ }
      }
    }
  }

  private broadcastSystem(message: string, style?: string) {
    this.broadcast({ type: "systemMessage", message, style });
  }

  private broadcastGameState() {
    // Send sanitized state to each player
    for (const ws of this.ctx.getWebSockets()) {
      const tags = this.ctx.getTags(ws);
      const playerId = tags[0];
      const isDrawer =
        this.state.currentDrawerIndex >= 0 &&
        this.state.currentDrawerIndex < this.state.players.length &&
        this.state.players[this.state.currentDrawerIndex].id === playerId;

      let currentWord = "";
      if (this.state.phase === "drawing") {
        if (isDrawer) {
          currentWord = this.state.currentWord;
        } else {
          currentWord = this.getHintString();
        }
      } else if (this.state.phase === "roundEnd" || this.state.phase === "gameEnd") {
        currentWord = this.state.currentWord;
      }

      const sanitized: SanitizedGameState = {
        phase: this.state.phase,
        players: this.state.players,
        currentDrawerIndex: this.state.currentDrawerIndex,
        currentWord,
        roundNumber: this.state.roundNumber,
        maxRounds: this.state.maxRounds,
        roundTimeLeft: this.state.roundTimeLeft,
        drawingData: this.state.drawingData,
      };

      try {
        ws.send(JSON.stringify({ type: "gameState", state: sanitized }));
      } catch (e) { /* ignore */ }
    }
  }
}
