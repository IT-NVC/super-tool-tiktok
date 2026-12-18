// Nhật ký theo từng tính năng: hiện trên giao diện (tab của tính năng đó), ghi file logs/<ngày>.log và run.log của
// sản phẩm (nếu có thư mục sản phẩm).
const fs = require('fs');
const path = require('path');

const LABELS = { sale: 'SALE', review: 'REVIEW', muse: 'MUSE', system: 'HỆ THỐNG' };

class Logger {
  constructor(logDir, broadcast) {
    this.logDir = logDir;
    this.broadcast = broadcast || (() => {});
    fs.mkdirSync(logDir, { recursive: true });
    // Giữ ít dòng gần nhất mỗi tính năng để giao diện mở sau vẫn thấy
    this.recent = {};
  }

  write(scope, message, productDir) {
    const time = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    const line = `[${time}] [${LABELS[scope] || scope}] ${message}`;
    console.log(line);
    const list = this.recent[scope] || (this.recent[scope] = []);
    list.push({ time, text: message });
    if (list.length > 300) list.shift();
    try { this.broadcast('log', { scope, time, text: message }); } catch (e) {}
    const day = new Date().toISOString().slice(0, 10);
    fs.appendFile(path.join(this.logDir, `${day}.log`), `${new Date().toISOString()} [${scope}] ${message}\n`, () => {});
    if (productDir) {
      try {
        fs.mkdirSync(productDir, { recursive: true });
        fs.appendFileSync(path.join(productDir, 'run.log'), `${new Date().toISOString()} ${message}\n`, 'utf8');
      } catch (e) {}
    }
  }

  scoped(scope) {
    return {
      log: (m, d) => this.write(scope, m, d),
      warn: (m, d) => this.write(scope, `⚠️ ${m}`, d),
      error: (m, d) => this.write(scope, `❌ ${m}`, d),
      success: (m, d) => this.write(scope, `✓ ${m}`, d)
    };
  }
}

module.exports = Logger;
