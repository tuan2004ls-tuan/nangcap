import React, { useState, useEffect } from "react";

const INITIAL_BET = 10;
const STORAGE_KEY = "betting_tool_state_v4";

// === HỆ SỐ K (cũ = 2, mới = 3) - CHỈ CẦN SỬA SỐ NÀY ===
// Mô hình "nợ": tổng nợ D, cược = D / K.
//   Thua x  -> D += x      -> cược kế = cược + x / K   (thua hết: ×(1 + 1/K))
//   Thắng x -> D -= x      -> cược kế = cược − x / K   = (cược×K − x) / K
// K = 2: thua hết ×1.5 ; K = 3: thua hết ×1.33 ; K = 2.857: thua hết ×1.35
const K = 2;
const WIN_MULT = K; // công thức thắng: (cược × K − thắng) / K
const STACK_DIV = K; // số ĐÁNH chia K
const CAPITAL_DIV = Math.round((K - 0.001) * 100) / 100; // vốn gốc chia (K − 0.03 phí, như cũ 2 − 0.03)
const LADDER_GAIN = K; // lãi rút thang = (số về − số công thức) × K (cũ ×2)
const LOSS_FULL_X = Math.round((1 + 1 / K) * 100) / 100; // hiển thị thua hết
const LOSS_HALF_X = Math.round((1 + 0.5 / K) * 100) / 100; // hiển thị thua nửa

// === RÚT THANG (LADDER) ===
// "Mốc đang giữ" = mốc nghìn ngay DƯỚI cược hiện tại, nhưng không bao giờ cao hơn
// 10.000k (cược > 10.000k thì luôn giữ mốc 10.000k như bản cũ).
// Khi THẮNG: nếu số công thức rơi xuống DƯỚI mốc đang giữ -> về đúng mốc đó,
// phần dư vào "Lãi rút thang" = (mốc - số công thức) x 2. Nếu không thì giữ số công thức
// (thắng ít -> đi theo công thức, VD 10.000k thắng nhỏ -> 9.949k, chưa xuống 9.000k).
const LADDER_TOP = 5000; // trần giữ mốc = 10.000k
const LADDER_STEP = 500; // mốc nghìn (1.000k)

// === CHIA HỆ SỐ theo mốc vốn khi vốn to ===
// Bật chế độ chia khi vốn > 50.000k. Hệ số theo mốc: 50tr→1.5, 100tr→2, 150tr→2.5,
// 200tr→3... mỗi +50.000k thì +0.5 (sàn 1.5).
// HAI TẦNG: Vốn gốc chạy /2.97. Số ĐÁNH (stack) chạy /3 riêng: thắng →
// (đánh×3 − thắng)/3. Stack < 20.000k thì reset = vốn ÷ hệ số. Stack thua → cược + thua/K (theo
// công thức thua) nhưng CHẶN ở vốn ÷ hệ số. Vốn về ≤ 20.000k thì tắt hẳn chế độ chia.
const STACK_ENTER = 50000; // > mức này thì BẬT chế độ chia
const STACK_EXIT = 20000; // vốn <= mức này thì TẮT; stack < mức này thì RESET
const STACK_TIER = 50000; // mỗi +50.000k vốn thì hệ số +0.5
const STACK_FINE = 25000; // số ĐÁNH khi tụt tới mức này thì đổi sang bước tinh
const STACK_FINE_STEP = 2500; // bước tinh = 20tr/10 (20 -> 18 -> 16...)

function round1(x) {
  return Math.round(x * 10) / 10;
}

// Hệ số chia theo mốc vốn (sàn 1.5)
function stackDivisor(capital) {
  const tier = Math.max(0, Math.floor((capital - STACK_ENTER) / STACK_TIER));
  return round1(1.5 + 0.5 * tier);
}

// Bật/tắt chế độ chia có "trễ": bật khi > 50m, tắt khi <= 20m, giữa thì giữ nguyên
function nextStackActive(prevActive, capital) {
  if (capital > STACK_ENTER) return true;
  if (capital <= STACK_EXIT) return false;
  return prevActive;
}

function formatMoney(val) {
  return (
    (Number(val) || 0).toLocaleString("vi-VN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }) + "k"
  );
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

// Vốn gốc khi thắng: (cược×3 − thắng) / 2.97
function calcNextBetOnWin(currentBet, wonAmount) {
  return (currentBet * WIN_MULT - wonAmount) / CAPITAL_DIV;
}

// Số ĐÁNH (stack) khi thắng: (đánh×3 − thắng) / 3
function calcNextStackOnWin(placed, wonAmount) {
  return (placed * WIN_MULT - wonAmount) / STACK_DIV;
}

// Công thức thua theo mô hình nợ: lượt sau = cược hiện tại + (số tiền đã thua) / K
// (K = 2 thì giống cũ: cược + 0.5 × thua)
function calcNextBetOnLoss(currentBet, lostAmount) {
  return currentBet + lostAmount / K;
}

function computeWinNext(currentBet, won) {
  const formulaNext = Math.max(0, round2(calcNextBetOnWin(currentBet, won)));
  // Mốc đang giữ: mốc nghìn ngay dưới cược, nhưng tối đa là 10.000k.
  const line = Math.min(
    LADDER_TOP,
    Math.ceil(currentBet / LADDER_STEP) * LADDER_STEP - LADDER_STEP
  );
  if (line > 0 && formulaNext < line) {
    return {
      nextBet: line,
      ladder: true,
      formulaNext,
      gain: round2((line - formulaNext) * LADDER_GAIN),
    };
  }
  return { nextBet: formulaNext, ladder: false, formulaNext, gain: 0 };
}

export default function App() {
  // Core States
  const [history, setHistory] = useState([]);
  const [currentBet, setCurrentBet] = useState(INITIAL_BET);
  const [round, setRound] = useState(1);
  const [totalLost, setTotalLost] = useState(0);
  const [totalWon, setTotalWon] = useState(0);
  const [ladderProfit, setLadderProfit] = useState(0);
  const [stackActive, setStackActive] = useState(false);
  const [stackBet, setStackBet] = useState(0);
  const [stackRung, setStackRung] = useState(0); // mốc hiện tại (0 = chưa lên thang)
  const [stackStep, setStackStep] = useState(0); // bước cố định = mốc kích hoạt / 10
  const [confirmReset, setConfirmReset] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  // UI Interactive States
  const [wonInput, setWonInput] = useState("");
  const [showWonInput, setShowWonInput] = useState(false);
  const [loseInput, setLoseInput] = useState("");
  const [showLoseInput, setShowLoseInput] = useState(false);
  const [isEditingBet, setIsEditingBet] = useState(false);
  const [editBetInput, setEditBetInput] = useState("");
  const [showWithdrawInput, setShowWithdrawInput] = useState(false);
  const [withdrawInput, setWithdrawInput] = useState("");

  // Load state from storage on mount
  useEffect(() => {
    // Inject iOS PWA Meta Tags dynamically for seamless "Add to Home Screen" experience
    const metaTags = [
      { name: "apple-mobile-web-app-capable", content: "yes" },
      {
        name: "apple-mobile-web-app-status-bar-style",
        content: "black-translucent",
      },
      { name: "apple-mobile-web-app-title", content: "Capital Pro" },
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1.0, user-scalable=no, viewport-fit=cover",
      },
    ];

    metaTags.forEach((tag) => {
      let el = document.querySelector(`meta[name="${tag.name}"]`);
      if (!el) {
        el = document.createElement("meta");
        el.setAttribute("name", tag.name);
        document.head.appendChild(el);
      }
      el.setAttribute("content", tag.content);
    });

    let mounted = true;
    (async () => {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (mounted && saved) {
          const parsed = JSON.parse(saved);
          if (parsed.history) setHistory(parsed.history);
          if (parsed.currentBet !== undefined) setCurrentBet(parsed.currentBet);
          if (parsed.round !== undefined) setRound(parsed.round);
          if (parsed.totalLost !== undefined) setTotalLost(parsed.totalLost);
          if (parsed.totalWon !== undefined) setTotalWon(parsed.totalWon);
          if (parsed.ladderProfit !== undefined)
            setLadderProfit(parsed.ladderProfit);
          const cap =
            parsed.currentBet !== undefined ? parsed.currentBet : INITIAL_BET;
          const sa = nextStackActive(parsed.stackActive ?? false, cap);
          let sb = parsed.stackBet;
          if (sa && (sb === undefined || sb <= 0)) {
            sb = round2(cap / stackDivisor(cap));
          }
          setStackActive(sa);
          setStackBet(sb ?? 0);
          setStackRung(sa ? (parsed.stackRung ?? 0) : 0);
          setStackStep(sa ? (parsed.stackStep ?? 0) : 0);
        }
      } catch (e) {
        // Chưa có dữ liệu lưu trước đó - bình thường ở lần chạy đầu
      } finally {
        if (mounted) setIsLoaded(true);
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  // Save state whenever it changes (sau khi đã load xong)
  useEffect(() => {
    if (!isLoaded) return;
    (async () => {
      try {
        const stateToSave = {
          history,
          currentBet,
          round,
          totalLost,
          totalWon,
          ladderProfit,
          stackActive,
          stackBet,
          stackRung,
          stackStep,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
      } catch (e) {
        console.error("Lỗi khi lưu dữ liệu:", e);
      }
    })();
  }, [
    history,
    currentBet,
    round,
    totalLost,
    totalWon,
    ladderProfit,
    stackActive,
    stackBet,
    stackRung,
    stackStep,
    isLoaded,
  ]);

  // Helper to append history and keep only the latest 20 items
  const updateHistory = (newItem) => {
    setHistory((prev) => {
      const updated = [newItem, ...prev];
      return updated.slice(0, 20); // Maintain exactly up to 20 most recent records
    });
  };

  function getTimestamp() {
    return new Date().toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  // Hệ số reset & số tiền ĐẶT thực tế cho lượt này
  const stackDiv = stackActive ? stackDivisor(currentBet) : 1;
  const placedBet = stackActive ? Math.max(0, round2(stackBet)) : currentBet;
  // Số đánh khi reset = vốn ÷ hệ số của vốn đó
  const resetBetFor = (total) => Math.max(0, round2(total / stackDivisor(total)));
  // Mốc lượt kế: trên thang thì bước cố định (bước tinh 2tr khi ≤20tr); chưa lên thì theo bet vs vốn/10
  const stackA = stackActive ? round2(currentBet / 10) : 0;
  const stackNextMilestone = !stackActive
    ? 0
    : stackRung > 0
    ? stackRung > STACK_FINE &&
      round2(stackRung - stackStep) < STACK_FINE
      ? STACK_FINE
      : round2(stackRung - (stackRung <= STACK_FINE ? STACK_FINE_STEP : stackStep))
    : placedBet > stackA
    ? placedBet > Math.max(stackA, STACK_FINE)
      ? Math.max(stackA, STACK_FINE)
      : round2(placedBet - STACK_FINE_STEP)
    : round2(placedBet - round2(placedBet / 10));
  // Stack hiện tại có phải vừa reset từ vốn (để hiển thị nhãn ÷hệ số) không
  const stackIsFresh =
    stackActive && Math.abs(placedBet - resetBetFor(currentBet)) < 0.5;

  // Xử lý THUA chung cho cả 3 nút
  function commitLoss(lost, resultLabel) {
    const totalNext = Math.max(0, round2(calcNextBetOnLoss(currentBet, lost)));
    const sa = nextStackActive(stackActive, totalNext);
    let newStack = 0;
    if (stackActive) {
      // Stack thua: tăng theo công thức thua (cược + thua / K)
      const grown = Math.max(0, round2(calcNextBetOnLoss(placedBet, lost)));
      // Chỉ CHẶN ở vốn÷hệ số khi vốn còn TRÊN 50tr (vùng chia thật); dưới 50tr thì tăng thẳng
      newStack =
        currentBet > STACK_ENTER ? Math.min(grown, resetBetFor(totalNext)) : grown;
    } else if (sa) {
      // Từ chế độ thường vừa vượt 50m -> vào chia
      newStack = resetBetFor(totalNext);
    }
    const nextPlaced = sa ? newStack : totalNext;

    updateHistory({
      round,
      bet: placedBet,
      capital: stackActive ? currentBet : undefined,
      div: stackActive ? stackDiv : undefined,
      stack: stackActive,
      result: resultLabel,
      lost,
      won: 0,
      nextBet: nextPlaced,
      time: getTimestamp(),
    });
    setTotalLost((p) => p + lost);
    setCurrentBet(totalNext);
    setStackActive(sa);
    setStackBet(sa ? newStack : 0);
    setStackRung(0); // thua -> rời thang, neo lại mốc khi gỡ
    setStackStep(0);
    setRound((r) => r + 1);
    setShowWonInput(false);
    setShowLoseInput(false);
    setWonInput("");
    setLoseInput("");
  }

  function handleLose() {
    commitLoss(placedBet, "thua hết");
  }

  function handleHalfLose() {
    commitLoss(placedBet / 2, "thua nửa");
  }

  function handleLoseConfirm() {
    const raw = parseFloat(loseInput);
    if (isNaN(raw) || raw <= 0) return;
    commitLoss(raw, "thua khác"); // không giới hạn
  }

  function handleWinConfirm() {
    const won = parseFloat(wonInput);
    if (isNaN(won) || won <= 0) return;

    if (stackActive) {
      // TẦNG 1 - vốn gốc /2.97 ; TẦNG 2 - số đánh /3 ; MỐC bước CỐ ĐỊNH
      const totalF = Math.max(0, round2(calcNextBetOnWin(currentBet, won)));
      const stackF = Math.max(0, round2(calcNextStackOnWin(placedBet, won)));
      // Trên thang: bước cố định. Chưa lên thang: chọn mốc theo bet vs vốn/10
      let step;
      let milestone;
      if (stackRung > 0) {
        // Số đánh tụt tới ≤ 20tr thì dùng bước tinh 2tr (20 -> 18 -> 16...)
        step = stackRung <= STACK_FINE ? STACK_FINE_STEP : stackStep;
        milestone = round2(stackRung - step);
        // Không nhảy vọt qua 20tr: đang trên 20 mà bước xuống dưới thì dừng ở 20 trước
        if (stackRung > STACK_FINE && milestone < STACK_FINE) {
          milestone = STACK_FINE;
        }
      } else {
        const A = round2(currentBet / 10); // vốn/10
        if (placedBet > A) {
          // bet đang phía trên vốn/10 (đang gỡ)
          const target = Math.max(A, STACK_FINE); // kéo về, tối thiểu 20tr
          if (placedBet > target) {
            // bet còn TRÊN mốc -> kéo về mốc
            milestone = target;
            step =
              target <= STACK_FINE ? STACK_FINE_STEP : round2(target / 10);
          } else {
            // bet đã ≤ 20tr (trong vùng tinh) -> đi thang tinh xuống, KHÔNG kéo lên
            step = STACK_FINE_STEP;
            milestone = round2(placedBet - step);
          }
        } else {
          // bet nhỏ (≤ vốn/10) -> đi thang xuống từ bet, bước = bet/10
          step = round2(placedBet / 10);
          milestone = round2(placedBet - step);
        }
      }

      let newStack;
      let newRung;
      let newStep;
      if (milestone > 0 && stackF <= milestone) {
        // Giữ ở mốc để giảm TIỀN ĐẶT (không đụng vào vốn gốc)
        newStack = milestone;
        newRung = milestone;
        newStep = step;
      } else {
        // Thắng ít -> đi theo công thức /3, giữ nguyên thang
        newStack = stackF;
        newRung = stackRung;
        newStep = stackStep;
      }
      // Vốn gốc luôn chạy đúng công thức /2.97 (chia chỉ đổi tiền đặt, không đổi vốn gốc)
      const newTotal = totalF;

      const sa = nextStackActive(true, newTotal);
      if (!sa) {
        newStack = 0;
        newRung = 0;
        newStep = 0;
      }
      const nextPlaced = sa ? newStack : newTotal;

      updateHistory({
        round,
        bet: placedBet,
        capital: currentBet,
        div: stackDiv,
        stack: true,
        result: "thắng",
        won,
        nextBet: nextPlaced,
        time: getTimestamp(),
      });
      setTotalWon((p) => p + won);
      setCurrentBet(newTotal);
      setStackActive(sa);
      setStackBet(sa ? newStack : 0);
      setStackRung(sa ? newRung : 0);
      setStackStep(sa ? newStep : 0);
      setRound((r) => r + 1);
      setShowWonInput(false);
      setWonInput("");
      return;
    }

    // Chế độ thường (có rút thang khoá lãi)
    const res = computeWinNext(currentBet, won);

    updateHistory({
      round,
      bet: currentBet,
      result: "thắng",
      won,
      nextBet: res.nextBet,
      ladder: res.ladder,
      formulaNext: res.ladder ? res.formulaNext : undefined,
      gain: res.ladder ? res.gain : 0,
      time: getTimestamp(),
    });
    setTotalWon((p) => p + won);
    setCurrentBet(res.nextBet);
    if (res.ladder) setLadderProfit((p) => round2(p + res.gain));
    setRound((r) => r + 1);
    setShowWonInput(false);
    setWonInput("");
  }

  function handleWithdrawConfirm() {
    const amt = parseFloat(withdrawInput);
    if (isNaN(amt) || amt <= 0) return;
    setLadderProfit((p) => Math.max(0, round2(p - amt)));
    setShowWithdrawInput(false);
    setWithdrawInput("");
  }

  function handleSaveManualBet() {
    const newBet = parseFloat(editBetInput);
    if (!isNaN(newBet) && newBet >= 0) {
      const b = round2(newBet);
      const sa = nextStackActive(stackActive, b);
      setCurrentBet(b);
      setStackActive(sa);
      setStackBet(sa ? resetBetFor(b) : 0);
      setStackRung(0);
      setStackStep(0);
      setIsEditingBet(false);
    }
  }

  function doReset() {
    setHistory([]);
    setCurrentBet(INITIAL_BET);
    setRound(1);
    setWonInput("");
    setLoseInput("");
    setShowWonInput(false);
    setShowLoseInput(false);
    setTotalLost(0);
    setTotalWon(0);
    setLadderProfit(0);
    setStackActive(false);
    setStackBet(0);
    setStackRung(0);
    setStackStep(0);
    setShowWithdrawInput(false);
    setWithdrawInput("");
    setConfirmReset(false);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  const netPnL = totalWon - totalLost;
  const loseInputVal = parseFloat(loseInput);
  const wonInputVal = parseFloat(wonInput);

  // Dự tính rút thang cho ô nhập THẮNG (chế độ thường)
  const winPreview = computeWinNext(currentBet, wonInputVal);
  const winFormulaNext = winPreview.formulaNext;
  const winWillLadder = winPreview.ladder;
  const winNextPreview = winPreview.nextBet;
  const winGainPreview = winPreview.gain;

  // Dự tính khi THẮNG trong stack mode (2 tầng + mốc bậc thang)
  const winTotalF = Math.max(
    0,
    round2(calcNextBetOnWin(currentBet, wonInputVal))
  );
  const winStackF = Math.max(
    0,
    round2(calcNextStackOnWin(placedBet, wonInputVal))
  );
  const winMilestone = stackNextMilestone;
  const winHold = winMilestone > 0 && winStackF <= winMilestone;
  const winTotalNext = winTotalF; // vốn gốc luôn /2.97, không trừ giảm âm
  const winNextActive = nextStackActive(true, winTotalNext);
  let winNextPlaced = winHold ? winMilestone : winStackF;
  if (!winNextActive) {
    winNextPlaced = winTotalNext;
  }

  // Premium Luxury Color Palette (Midnight Sapphire & Brushed Gold Accents)
  const colors = {
    bg: "#0A0E1A",
    cardBg: "#131A30",
    cardBorder: "#232D4B",
    textMain: "#F4F6FA",
    textMuted: "#7E8B9B",
    gold: "#D4AF37",
    goldLight: "#F3E5AB",
    red: "#E05656",
    orange: "#E29543",
    green: "#4EAF6F",
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        background: colors.bg,
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Helvetica Neue', sans-serif",
        color: colors.textMain,
        padding:
          "calc(20px + env(safe-area-inset-top)) 16px calc(30px + env(safe-area-inset-bottom)) 16px",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        WebkitUserSelect: "none",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 440,
          display: "flex",
          flexDirection: "column",
          gap: 18,
        }}
      >
        {/* Header */}
        <div style={{ textAlign: "center", marginTop: 8, marginBottom: 4 }}>
          <div
            style={{
              fontSize: 10,
              letterSpacing: "3px",
              color: colors.gold,
              fontWeight: 700,
              textTransform: "uppercase",
              marginBottom: 4,
            }}
          >
            Asset Management
          </div>
          <h1
            style={{
              fontSize: 24,
              fontWeight: 800,
              margin: 0,
              letterSpacing: "-0.5px",
              color: colors.textMain,
            }}
          >
            CAPITAL CONTROL
          </h1>
        </div>

        {/* Current Round Card (Interactive Edit Vốn) */}
        <div
          style={{
            background: `linear-gradient(145deg, ${colors.cardBg}, #18223F)`,
            border: `1px solid ${colors.cardBorder}`,
            borderRadius: 20,
            padding: "22px",
            boxShadow: "0 10px 30px rgba(0,0,0,0.3)",
            position: "relative",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <span
              style={{
                fontSize: 12,
                color: colors.textMuted,
                fontWeight: 600,
                letterSpacing: "1px",
              }}
            >
              PHIÊN ĐÁNH #{round}
            </span>
            <button
              onClick={() => {
                setEditBetInput(currentBet.toString());
                setIsEditingBet(!isEditingBet);
              }}
              style={{
                background: isEditingBet
                  ? colors.gold
                  : "rgba(212, 175, 55, 0.12)",
                border: "none",
                borderRadius: 20,
                padding: "4px 12px",
                color: isEditingBet ? colors.bg : colors.gold,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.2s ease",
              }}
            >
              {isEditingBet ? "Đang sửa" : "✏️ Sửa Vốn"}
            </button>
          </div>

          {isEditingBet ? (
            <div
              style={{
                display: "flex",
                gap: 10,
                alignItems: "center",
                marginTop: 8,
              }}
            >
              <input
                type="number"
                value={editBetInput}
                onChange={(e) => setEditBetInput(e.target.value)}
                style={{
                  flex: 1,
                  background: "#0A0E1A",
                  border: `1.5px solid ${colors.gold}`,
                  borderRadius: 12,
                  padding: "10px 14px",
                  color: "#fff",
                  fontSize: 22,
                  fontWeight: 700,
                  outline: "none",
                }}
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && handleSaveManualBet()}
              />
              <button
                onClick={handleSaveManualBet}
                style={{
                  background: colors.gold,
                  border: "none",
                  borderRadius: 12,
                  padding: "12px 18px",
                  color: colors.bg,
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Lưu
              </button>
            </div>
          ) : (
            <div
              style={{
                fontSize: 44,
                fontWeight: 900,
                color: colors.goldLight,
                letterSpacing: "-1px",
              }}
            >
              {formatMoney(currentBet)}
            </div>
          )}

          <div
            style={{
              fontSize: 12,
              color: colors.textMuted,
              marginTop: 6,
              fontWeight: 400,
            }}
          >
            {isEditingBet
              ? "Nhập số tiền vốn mới mong muốn"
              : stackActive
              ? `Vốn gốc (dùng cho công thức /${CAPITAL_DIV})`
              : "Số tiền phân phối chuẩn cho lượt này"}
          </div>

          {!isEditingBet && stackActive && (
            <div
              style={{
                marginTop: 12,
                padding: "10px 14px",
                background: "rgba(78, 175, 111, 0.12)",
                border: `1px solid rgba(78, 175, 111, 0.35)`,
                borderRadius: 12,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span
                style={{ fontSize: 12, color: colors.green, fontWeight: 700 }}
              >
                🎯 ĐÁNH LƯỢT NÀY{" "}
                {stackIsFresh ? `(÷${stackDiv})` : `(stack /${STACK_DIV})`}
              </span>
              <span
                style={{ fontSize: 22, color: colors.green, fontWeight: 900 }}
              >
                {formatMoney(placedBet)}
              </span>
            </div>
          )}

          {!isEditingBet && stackActive && (
            <div
              style={{
                marginTop: 8,
                padding: "8px 10px",
                background: "rgba(78, 175, 111, 0.08)",
                border: `1px solid rgba(78, 175, 111, 0.22)`,
                borderRadius: 10,
                fontSize: 11,
                color: colors.green,
                fontWeight: 700,
              }}
            >
              Số đánh chạy /{STACK_DIV} · mốc kế {formatMoney(stackNextMilestone)}
              {stackRung > 0
                ? stackRung <= STACK_FINE
                  ? ` (bước tinh ${formatMoney(STACK_FINE_STEP)})`
                  : ` (bước cố định ${formatMoney(stackStep)})`
                : placedBet > Math.max(stackA, STACK_FINE)
                ? ` (kéo về ${formatMoney(Math.max(stackA, STACK_FINE))})`
                : placedBet > stackA
                ? ` (bước tinh ${formatMoney(STACK_FINE_STEP)})`
                : ` (đi thang từ bet, bước ${formatMoney(round2(placedBet / 10))})`}
                . Giữ mốc CHỈ để giảm tiền đặt; vốn gốc luôn chạy /{CAPITAL_DIV}. Vốn ≤ 20tr thì thôi
              chia.
            </div>
          )}

          {!isEditingBet && !stackActive && currentBet > LADDER_STEP && (
            <div
              style={{
                marginTop: 10,
                padding: "8px 10px",
                background: "rgba(212, 175, 55, 0.10)",
                border: `1px solid rgba(212, 175, 55, 0.25)`,
                borderRadius: 10,
                fontSize: 11,
                color: colors.gold,
                fontWeight: 700,
              }}
            >
              🪜 Đang giữ mốc{" "}
              {formatMoney(
                Math.min(
                  LADDER_TOP,
                  Math.ceil(currentBet / LADDER_STEP) * LADDER_STEP - LADDER_STEP
                )
              )}{" "}
              · thắng nhiều tụt xuống mốc này & khoá lãi, thắng ít đi theo công thức
            </div>
          )}
        </div>

        {/* Action Panel */}
        {!showWonInput && !showLoseInput ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 10,
            }}
          >
            <button
              onClick={handleLose}
              style={{
                padding: "16px 8px",
                background: "#22161B",
                border: `1px solid rgba(224, 86, 86, 0.3)`,
                borderRadius: 16,
                color: colors.red,
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
                lineHeight: 1.4,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
              }}
            >
              <span style={{ fontSize: 18 }}>😞</span>
              <span>Thua Hết</span>
              <span style={{ fontSize: 10, fontWeight: 500, opacity: 0.6 }}>
                {stackActive ? `Mất ${formatMoney(placedBet)}` : `Lượt sau ×${LOSS_FULL_X}`}
              </span>
            </button>

            <button
              onClick={handleHalfLose}
              style={{
                padding: "16px 8px",
                background: "#241B15",
                border: `1px solid rgba(226, 149, 67, 0.3)`,
                borderRadius: 16,
                color: colors.orange,
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
                lineHeight: 1.4,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
              }}
            >
              <span style={{ fontSize: 18 }}>😐</span>
              <span>Thua Nửa</span>
              <span style={{ fontSize: 10, fontWeight: 500, opacity: 0.6 }}>
                {stackActive
                  ? `Mất ${formatMoney(placedBet / 2)}`
                  : `Lượt sau ×${LOSS_HALF_X}`}
              </span>
            </button>

            <button
              onClick={() => setShowLoseInput(true)}
              style={{
                padding: "16px 8px",
                background: "#22161B",
                border: `1px solid rgba(224, 86, 86, 0.3)`,
                borderRadius: 16,
                color: colors.red,
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
                lineHeight: 1.4,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
              }}
            >
              <span style={{ fontSize: 18 }}>📉</span>
              <span>Thua Khác</span>
              <span style={{ fontSize: 10, fontWeight: 500, opacity: 0.6 }}>
                Nhập số tiền
              </span>
            </button>

            <button
              onClick={() => setShowWonInput(true)}
              style={{
                padding: "16px 8px",
                background: "#14241D",
                border: `1px solid rgba(78, 175, 111, 0.3)`,
                borderRadius: 16,
                color: colors.green,
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
                lineHeight: 1.4,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
              }}
            >
              <span style={{ fontSize: 18 }}>🏆</span>
              <span>Thắng</span>
              <span style={{ fontSize: 10, fontWeight: 500, opacity: 0.6 }}>
                Khớp lệnh thực nhận
              </span>
            </button>
          </div>
        ) : showLoseInput ? (
          <div
            style={{
              background: colors.cardBg,
              border: `1px solid ${colors.cardBorder}`,
              borderRadius: 18,
              padding: 18,
              boxShadow: "0 8px 24px rgba(0,0,0,0.2)",
            }}
          >
            <div
              style={{
                fontSize: 13,
                color: colors.red,
                marginBottom: 10,
                fontWeight: 600,
              }}
            >
              Nhập số tiền đã thua thực tế (k):
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="number"
                value={loseInput}
                onChange={(e) => setLoseInput(e.target.value)}
                placeholder="Ví dụ: 15"
                style={{
                  flex: 1,
                  padding: "12px 14px",
                  background: colors.bg,
                  border: `1px solid ${colors.cardBorder}`,
                  borderRadius: 12,
                  color: "#fff",
                  fontSize: 18,
                  fontWeight: 700,
                  outline: "none",
                }}
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && handleLoseConfirm()}
              />
              <button
                onClick={handleLoseConfirm}
                style={{
                  padding: "12px 22px",
                  background: colors.red,
                  border: "none",
                  borderRadius: 12,
                  color: "#fff",
                  fontSize: 16,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ✓
              </button>
              <button
                onClick={() => {
                  setShowLoseInput(false);
                  setLoseInput("");
                }}
                style={{
                  padding: "12px 16px",
                  background: "rgba(224, 86, 86, 0.15)",
                  border: "none",
                  borderRadius: 12,
                  color: colors.red,
                  fontSize: 14,
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>

            {loseInput && !isNaN(loseInputVal) && loseInputVal > 0 && (
              <div
                style={{
                  marginTop: 12,
                  fontSize: 11,
                  color: colors.textMuted,
                  lineHeight: 1.5,
                }}
              >
                Dự kiến lượt kế tiếp:{" "}
                <span style={{ color: colors.gold, fontWeight: 700 }}>
                  {formatMoney(
                    Math.max(
                      0,
                      round2(calcNextBetOnLoss(currentBet, loseInputVal))
                    )
                  )}
                </span>
                <br />
                <span style={{ fontStyle: "italic" }}>
                  Công thức: {formatMoney(currentBet)} + {formatMoney(loseInputVal)} / {K}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div
            style={{
              background: colors.cardBg,
              border: `1px solid ${colors.cardBorder}`,
              borderRadius: 18,
              padding: 18,
              boxShadow: "0 8px 24px rgba(0,0,0,0.2)",
            }}
          >
            <div
              style={{
                fontSize: 13,
                color: colors.green,
                marginBottom: 10,
                fontWeight: 600,
              }}
            >
              {stackActive
                ? `Nhập số thắng thực tế (bạn đặt ${formatMoney(placedBet)}):`
                : "Nhập chính xác số tiền thắng thực tế (k):"}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="number"
                value={wonInput}
                onChange={(e) => setWonInput(e.target.value)}
                placeholder="Ví dụ: 19.5"
                style={{
                  flex: 1,
                  padding: "12px 14px",
                  background: colors.bg,
                  border: `1px solid ${colors.cardBorder}`,
                  borderRadius: 12,
                  color: "#fff",
                  fontSize: 18,
                  fontWeight: 700,
                  outline: "none",
                }}
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && handleWinConfirm()}
              />
              <button
                onClick={handleWinConfirm}
                style={{
                  padding: "12px 22px",
                  background: colors.green,
                  border: "none",
                  borderRadius: 12,
                  color: "#fff",
                  fontSize: 16,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ✓
              </button>
              <button
                onClick={() => {
                  setShowWonInput(false);
                  setWonInput("");
                }}
                style={{
                  padding: "12px 16px",
                  background: "rgba(224, 86, 86, 0.15)",
                  border: "none",
                  borderRadius: 12,
                  color: colors.red,
                  fontSize: 14,
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>

            {wonInput && !isNaN(wonInputVal) && wonInputVal > 0 && (
              <div
                style={{
                  marginTop: 12,
                  fontSize: 11,
                  color: colors.textMuted,
                  lineHeight: 1.5,
                }}
              >
                Dự kiến lượt kế tiếp:{" "}
                <span style={{ color: colors.gold, fontWeight: 700 }}>
                  {formatMoney(stackActive ? winTotalNext : winNextPreview)}
                </span>
                <br />
                {stackActive ? (
                  <>
                    <span style={{ fontStyle: "italic" }}>
                      Đánh /{STACK_DIV} = {formatMoney(winStackF)} · mốc{" "}
                      {formatMoney(winMilestone)}
                      {winHold ? " → giữ mốc (chỉ giảm tiền đặt)" : " → theo công thức"}
                    </span>
                    <br />
                    <span style={{ color: colors.green, fontWeight: 700 }}>
                      🎯 Đánh lượt kế:{" "}
                      {!winNextActive
                        ? `${formatMoney(winNextPlaced)} (thoát chia)`
                        : `${formatMoney(winNextPlaced)}`}
                    </span>
                  </>
                ) : winWillLadder ? (
                  <>
                    <span style={{ fontStyle: "italic" }}>
                      🪜 Bám mốc: về {formatMoney(winNextPreview)} (thay vì{" "}
                      {formatMoney(winFormulaNext)} theo công thức)
                    </span>
                    <br />
                    <span style={{ color: colors.green, fontWeight: 700 }}>
                      Lãi khoá thêm: +{formatMoney(winGainPreview)}
                    </span>{" "}
                    <span style={{ fontStyle: "italic" }}>
                      = ( {formatMoney(winNextPreview)} −{" "}
                      {formatMoney(winFormulaNext)} ) × {LADDER_GAIN}
                    </span>
                  </>
                ) : (
                  <span style={{ fontStyle: "italic" }}>
                    Công thức: ( {formatMoney(currentBet)} × {WIN_MULT} −{" "}
                    {formatMoney(wonInputVal)} ) / {CAPITAL_DIV}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Ô LÃI RÚT THANG (có thể rút ra) */}
        <div
          style={{
            background: `linear-gradient(145deg, #14241D, #101E19)`,
            border: `1px solid rgba(78, 175, 111, 0.35)`,
            borderRadius: 18,
            padding: "18px",
            boxShadow: "0 8px 24px rgba(0,0,0,0.2)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 8,
            }}
          >
            <span
              style={{
                fontSize: 11,
                color: colors.green,
                fontWeight: 700,
                letterSpacing: "1px",
              }}
            >
              💰 LÃI RÚT THANG (ĐÃ KHOÁ)
            </span>
            <button
              onClick={() => {
                setWithdrawInput("");
                setShowWithdrawInput(!showWithdrawInput);
              }}
              style={{
                background: showWithdrawInput
                  ? colors.green
                  : "rgba(78, 175, 111, 0.15)",
                border: "none",
                borderRadius: 20,
                padding: "5px 14px",
                color: showWithdrawInput ? colors.bg : colors.green,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {showWithdrawInput ? "Đóng" : "➖ Rút Lãi"}
            </button>
          </div>

          <div
            style={{
              fontSize: 34,
              fontWeight: 900,
              color: colors.green,
              letterSpacing: "-0.5px",
            }}
          >
            {formatMoney(ladderProfit)}
          </div>

          {showWithdrawInput ? (
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <input
                type="number"
                value={withdrawInput}
                onChange={(e) => setWithdrawInput(e.target.value)}
                placeholder="Số lãi muốn rút ra (k)"
                style={{
                  flex: 1,
                  padding: "12px 14px",
                  background: colors.bg,
                  border: `1px solid rgba(78, 175, 111, 0.4)`,
                  borderRadius: 12,
                  color: "#fff",
                  fontSize: 16,
                  fontWeight: 700,
                  outline: "none",
                }}
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && handleWithdrawConfirm()}
              />
              <button
                onClick={handleWithdrawConfirm}
                style={{
                  padding: "12px 20px",
                  background: colors.green,
                  border: "none",
                  borderRadius: 12,
                  color: "#fff",
                  fontSize: 16,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ✓
              </button>
            </div>
          ) : (
            <div
              style={{
                fontSize: 11,
                color: colors.textMuted,
                marginTop: 6,
              }}
            >
              Mỗi bậc rút thang cộng ( số về − số công thức ) × {LADDER_GAIN} · bấm "Rút Lãi"
              để trừ khi lấy tiền ra
            </div>
          )}
        </div>

        {/* Executive Stats Block */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            gap: 10,
            background: colors.cardBg,
            border: `1px solid ${colors.cardBorder}`,
            borderRadius: 16,
            padding: "12px",
          }}
        >
          {[
            {
              label: "VỐN ĐÃ BỎ",
              value: formatMoney(totalLost),
              color: colors.textMain,
            },
            {
              label: "TỔNG THẮNG",
              value: formatMoney(totalWon),
              color: colors.green,
            },
            {
              label: "NET PNL",
              value: (netPnL >= 0 ? "+" : "") + formatMoney(netPnL),
              color: netPnL >= 0 ? colors.green : colors.red,
            },
          ].map((s, idx) => (
            <div
              key={idx}
              style={{
                textAlign: "center",
                borderRight:
                  idx < 2 ? `1px solid ${colors.cardBorder}` : "none",
                padding: "4px 0",
              }}
            >
              <div
                style={{
                  fontSize: 9,
                  color: colors.textMuted,
                  marginBottom: 2,
                  fontWeight: 600,
                  letterSpacing: "0.5px",
                }}
              >
                {s.label}
              </div>
              <div style={{ fontSize: 14, fontWeight: 800, color: s.color }}>
                {s.value}
              </div>
            </div>
          ))}
        </div>

        {/* Live Rolling History (Capped at last 20 sessions) */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "0 4px",
            }}
          >
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: colors.textMuted,
                letterSpacing: "1.5px",
              }}
            >
              LỊCH SỬ (TỐI ĐA 20 PHIÊN GẦN NHẤT)
            </span>
            {history.length > 0 && (
              <span
                style={{ fontSize: 11, color: colors.gold, fontWeight: 600 }}
              >
                {history.length} mục
              </span>
            )}
          </div>

          {history.length === 0 ? (
            <div
              style={{
                textAlign: "center",
                padding: "30px 16px",
                background: colors.cardBg,
                border: `1px dashed ${colors.cardBorder}`,
                borderRadius: 16,
                color: colors.textMuted,
                fontSize: 13,
              }}
            >
              Chưa có dữ liệu phiên cược nào được ghi nhận.
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                maxHeight: "360px",
                overflowY: "auto",
                paddingRight: 2,
              }}
            >
              {history.map((h, i) => {
                const isWin = h.result === "thắng";
                const isHalf = h.result === "thua nửa";
                const badgeColor = isWin
                  ? colors.green
                  : isHalf
                  ? colors.orange
                  : colors.red;
                const badgeBg = isWin
                  ? "rgba(78, 175, 111, 0.12)"
                  : isHalf
                  ? "rgba(226, 149, 67, 0.12)"
                  : "rgba(224, 86, 86, 0.12)";
                const fallbackLost =
                  h.result === "thua hết"
                    ? h.bet
                    : h.result === "thua nửa"
                    ? h.bet / 2
                    : 0;
                const displayLost = h.lost ?? fallbackLost;

                return (
                  <div
                    key={i}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "12px 14px",
                      background: colors.cardBg,
                      border: `1px solid ${
                        h.stack
                          ? "rgba(78,175,111,0.45)"
                          : h.ladder
                          ? "rgba(212,175,55,0.4)"
                          : colors.cardBorder
                      }`,
                      borderRadius: 14,
                    }}
                  >
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 10 }}
                    >
                      <div
                        style={{
                          padding: "4px 8px",
                          background: badgeBg,
                          borderRadius: 8,
                          color: badgeColor,
                          fontSize: 10,
                          fontWeight: 800,
                          textTransform: "uppercase",
                        }}
                      >
                        #{h.round}
                      </div>
                      <div>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 700,
                            color: colors.textMain,
                          }}
                        >
                          {h.stack ? "Đặt" : "Cược"}: {formatMoney(h.bet)}
                        </div>
                        <div style={{ fontSize: 11, color: colors.textMuted }}>
                          Kết quả:{" "}
                          <span style={{ color: badgeColor, fontWeight: 600 }}>
                            {h.result}
                          </span>
                          {isWin
                            ? ` (+${formatMoney(h.won)})`
                            : ` (-${formatMoney(displayLost)})`}
                        </div>
                        {h.stack && (
                          <div
                            style={{
                              fontSize: 10,
                              color: colors.green,
                              fontWeight: 700,
                              marginTop: 2,
                            }}
                          >
                            🎯 Stack · vốn {formatMoney(h.capital)} ÷ {h.div}
                          </div>
                        )}
                        {h.ladder && (
                          <div
                            style={{
                              fontSize: 10,
                              color: colors.gold,
                              fontWeight: 700,
                              marginTop: 2,
                            }}
                          >
                            🪜 Rút thang · lãi +{formatMoney(h.gain)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ textAlign: "right" }}>
                      <div
                        style={{
                          fontSize: 9,
                          color: colors.textMuted,
                          fontWeight: 500,
                        }}
                      >
                        KẾ TIẾP
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 800,
                          color: colors.gold,
                        }}
                      >
                        {formatMoney(h.nextBet)}
                      </div>
                      <div
                        style={{
                          fontSize: 8,
                          color: colors.textMuted,
                          marginTop: 1,
                        }}
                      >
                        {h.time || ""}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Global Reset */}
        {history.length > 0 &&
          (!confirmReset ? (
            <button
              onClick={() => setConfirmReset(true)}
              style={{
                width: "100%",
                padding: "14px",
                background: "transparent",
                border: `1.5px solid ${colors.cardBorder}`,
                borderRadius: 14,
                color: colors.textMuted,
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              ↺ Khởi Tạo Lại Toàn Bộ Dữ Liệu
            </button>
          ) : (
            <div
              style={{
                width: "100%",
                padding: "14px",
                background: "rgba(224, 86, 86, 0.08)",
                border: `1.5px solid ${colors.red}`,
                borderRadius: 14,
                boxSizing: "border-box",
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: colors.red,
                  fontWeight: 700,
                  textAlign: "center",
                  marginBottom: 10,
                }}
              >
                Xoá toàn bộ dữ liệu? Không thể hoàn tác.
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button
                  onClick={doReset}
                  style={{
                    flex: 1,
                    padding: "12px",
                    background: colors.red,
                    border: "none",
                    borderRadius: 12,
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Xoá hết
                </button>
                <button
                  onClick={() => setConfirmReset(false)}
                  style={{
                    flex: 1,
                    padding: "12px",
                    background: "transparent",
                    border: `1.5px solid ${colors.cardBorder}`,
                    borderRadius: 12,
                    color: colors.textMuted,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Huỷ
                </button>
              </div>
            </div>
          ))}

        {/* Footer */}
        <div
          style={{
            marginTop: 6,
            padding: "12px 14px",
            background: "rgba(20, 26, 46, 0.6)",
            border: `1px solid ${colors.cardBorder}`,
            borderRadius: 12,
            fontSize: 11,
            color: colors.textMuted,
            lineHeight: 1.6,
          }}
        >
          <div
            style={{
              color: colors.gold,
              marginBottom: 4,
              fontWeight: 700,
              fontSize: 10,
              letterSpacing: "0.5px",
            }}
          >
            CÔNG THỨC
          </div>
          Thua hết → ×{LOSS_FULL_X} · Thua nửa → ×{LOSS_HALF_X} · Thua khác → cược + (số tiền
          thua) / {K}
          <br />
          Thắng: ( Cược × {WIN_MULT} − Thắng ) / {CAPITAL_DIV}
          <br />
          Rút thang: giữ mốc nghìn ngay dưới cược (tối đa 10.000k). Thắng nhiều
          làm công thức rơi dưới mốc → về đúng mốc, phần dư vào lãi; thắng ít →
          đi theo công thức.
          <br />
          Lãi rút thang = ( số về − số công thức ) × {LADDER_GAIN}, cộng dồn & có thể rút ra.
          <br />
          Chia 2 tầng (vốn &gt; 50.000k): vốn gốc chạy /{CAPITAL_DIV}; số ĐÁNH chạy
          /{STACK_DIV} riêng ( đánh × {WIN_MULT} − thắng ) / {STACK_DIV}.
          Chọn mốc bậc thang: nếu bet &gt; vốn/10 (thua nhiều) → kéo về vốn/10, bước
          vốn/100; nếu bet ≤ vốn/10 (đang nhỏ) → đi thang xuống từ bet, bước bet/10.
          Trong chuỗi thắng giữ nguyên bước; khi số đánh tụt tới ≤ 20tr thì đổi bước
          tinh 2tr (20→18→16...). Công thức /{STACK_DIV} ≤ mốc → giữ ở mốc, phần dư
          cộng vào tiền đặt (giữ mốc CHỈ giảm tiền đặt, vốn gốc luôn /{CAPITAL_DIV}). Thua → ×{LOSS_FULL_X} và chọn lại mốc khi gỡ. Vốn ≤
          20.000k thì thôi chia.
          <br />
          Dữ liệu được lưu riêng cho bạn và tự động khôi phục khi mở lại.
        </div>
      </div>
    </div>
  );
}
