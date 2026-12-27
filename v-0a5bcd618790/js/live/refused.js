// 金鑰不能用（沒填或被拒絕）時每個畫面都一樣：不再查。填錯的可能是登入密碼，不留在瀏覽器裡；
// 登入成功過的金鑰留著，可能只是 TDX 暫時有問題
export function keyRefused(error, client) {
  if (error.code !== 'nokey' && error.code !== 'badkey') return false;
  if (error.code === 'badkey' && error.stage === 'token' && !error.worked) client.clearKey();
  return true;
}
