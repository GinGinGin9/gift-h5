'use strict'

const crypto = require('crypto')

function randInt(max) {
  return crypto.randomInt(max)
}

function shuffle(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1)
    const t = a[i]
    a[i] = a[j]
    a[j] = t
  }
  return a
}

// 单一环（Sattolo 算法）：没有自环，也没有互抽，适合 3 人以上
function singleCycle(ids) {
  const n = ids.length
  const a = ids.slice()
  for (let i = n - 1; i > 0; i--) {
    const j = randInt(i)
    const t = a[i]
    a[i] = a[j]
    a[j] = t
  }
  return ids.map((id, i) => ({ from: id, to: a[i] }))
}

// 均匀随机错排：精确保证“没有任何人抽到自己”
function derangement(ids) {
  const n = ids.length
  if (n < 2) throw new Error('至少需要 2 人才能抽签')
  if (n === 2) {
    return [
      { from: ids[0], to: ids[1] },
      { from: ids[1], to: ids[0] }
    ]
  }
  for (let attempt = 0; attempt < 2000; attempt++) {
    const p = shuffle(ids)
    let hasFixed = false
    for (let i = 0; i < n; i++) {
      if (p[i] === ids[i]) {
        hasFixed = true
        break
      }
    }
    if (!hasFixed) return ids.map((id, i) => ({ from: id, to: p[i] }))
  }
  // 理论上几乎不会走到这里，兜底用单一环
  return singleCycle(ids)
}

/**
 * 生成配对结果。
 * @param {string[]} ids 参与者 openid 列表
 * @param {boolean} avoidMutual 是否避免两人互送（3 人以上才有区别）
 * @returns {{from: string, to: string}[]}
 */
function buildPairs(ids, avoidMutual) {
  const list = Array.from(new Set(ids))
  if (list.length !== ids.length) throw new Error('参与者数据异常（存在重复）')
  if (list.length < 2) throw new Error('至少需要 2 人才能抽签')
  if (avoidMutual && list.length >= 3) return singleCycle(list)
  return derangement(list)
}

module.exports = { buildPairs, derangement, singleCycle }
