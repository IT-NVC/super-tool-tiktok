const test = require('node:test');
const assert = require('node:assert/strict');
const { assignRoundRobinUrls } = require('../features/sale/fileMatcher');

test('assignRoundRobinUrls - divides URLs circularly across products', () => {
  const products = [
    { name: 'sp1' },
    { name: 'sp2' },
    { name: 'sp3' },
    { name: 'sp4' }
  ];
  const urls = [
    'https://chatgpt.com/c/chat-1',
    'https://chatgpt.com/c/chat-2'
  ];

  const assigned = assignRoundRobinUrls(products, urls);
  assert.equal(assigned[0].assignedChatUrl, 'https://chatgpt.com/c/chat-1');
  assert.equal(assigned[1].assignedChatUrl, 'https://chatgpt.com/c/chat-2');
  assert.equal(assigned[2].assignedChatUrl, 'https://chatgpt.com/c/chat-1');
  assert.equal(assigned[3].assignedChatUrl, 'https://chatgpt.com/c/chat-2');
});

test('assignRoundRobinUrls - preserves already assigned chat URL if valid', () => {
  const products = [
    { name: 'sp1', assignedChatUrl: 'https://chatgpt.com/c/chat-2' },
    { name: 'sp2' }
  ];
  const urls = [
    'https://chatgpt.com/c/chat-1',
    'https://chatgpt.com/c/chat-2'
  ];

  const assigned = assignRoundRobinUrls(products, urls);
  assert.equal(assigned[0].assignedChatUrl, 'https://chatgpt.com/c/chat-2');
  assert.equal(assigned[1].assignedChatUrl, 'https://chatgpt.com/c/chat-2');
});

test('assignRoundRobinUrls - handles single URL or empty URLs gracefully', () => {
  const products = [{ name: 'sp1' }, { name: 'sp2' }];
  const assigned = assignRoundRobinUrls(products, []);
  assert.equal(assigned[0].assignedChatUrl, '');
  assert.equal(assigned[1].assignedChatUrl, '');
});
