import assert from 'node:assert/strict';
import test from 'node:test';

const { addSent, joinMemo, parseUnsentMemo } = await import(new URL('./shoppingMemo.ts', import.meta.url).href) as typeof import('./shoppingMemo');

test('다른 기기가 고치지 않았으면 여기서 적은 그대로 저장한다', () => {
    assert.equal(joinMemo('우유', '우유\n두부', '우유'), '우유\n두부');
    assert.equal(joinMemo('우유', '', '우유'), '', '비운 메모도 그대로');
    assert.equal(joinMemo('', '두부', '두부'), '두부', '이미 저장된 것을 다시 보낸 경우');
});

test('그사이 다른 기기에서 적은 줄과 여기서 적은 줄이 모두 남는다', () => {
    assert.equal(joinMemo('우유', '우유\n두부', '우유\n배추'), '우유\n배추\n두부');
    assert.equal(joinMemo('두부', '두부, 달걀', '두부, 배추 한 포기, 쌀 5kg'), '두부, 배추 한 포기, 쌀 5kg\n두부, 달걀');
});

test('다른 기기에서 이어 적은 메모를 예전 메모로 되돌리지 않는다', () => {
    assert.equal(joinMemo('', '두부', '두부, 배추 한 포기'), '두부, 배추 한 포기');
    assert.equal(joinMemo('우유', '', '이번 주: 두부'), '이번 주: 두부', '여기서 비운 것은 예전 메모뿐이다');
});

test('이름이 다른 재료의 일부여도 여기서 적은 줄이 사라지지 않는다', () => {
    assert.equal(joinMemo('', '파', '파프리카, 쪽파'), '파프리카, 쪽파\n파');
});

test('여기서 지운 줄은 다시 나타나지 않는다', () => {
    assert.equal(joinMemo('우유\n두부', '두부', '우유\n두부\n배추'), '두부\n배추');
});

test('기기에 남은 못 보낸 메모를 읽고, 깨진 값은 없는 것으로 본다', () => {
    assert.deepEqual(parseUnsentMemo('{"memo":"두부","before":"우유"}'), { memo: '두부', before: '우유' });
    for (const raw of [null, '', '두부', '{"memo":1}', '[]']) assert.equal(parseUnsentMemo(raw), null);
});

test('응답이 끊긴 저장 뒤에 고치거나 지운 줄은 되살아나지 않는다', () => {
    const sent = '우유\n두부 한 모';
    assert.equal(joinMemo('우유', '우유\n두부 두 모', sent, [sent]), '우유\n두부 두 모');
    assert.equal(joinMemo('우유', '우유', sent, [sent]), '우유');
    assert.equal(joinMemo('', '우유, 두부, 배추', '우유, 두부', ['우유, 두부']), '우유, 두부, 배추');
    assert.equal(joinMemo('우유', '우유\n두부 두 모', `${sent}\n배추`, [sent]), '우유\n배추\n두부 두 모', '그 뒤 다른 기기에서 적은 줄은 남는다');
});

test('응답이 끊긴 저장이 실은 도착하지 않았으면 그때 적은 줄도 함께 올라간다', () => {
    assert.equal(joinMemo('우유', '우유\n두부\n콩나물', '우유\n배추', ['우유\n두부']), '우유\n배추\n두부\n콩나물');
});

test('답을 못 받은 채 보낸 글도 기기에 함께 남는다', () => {
    assert.deepEqual(parseUnsentMemo('{"memo":"두부","before":"우유","sent":["배추"]}'), { memo: '두부', before: '우유', sent: ['배추'] });
    assert.deepEqual(parseUnsentMemo('{"memo":"두부","before":"우유","sent":[3]}'), { memo: '두부', before: '우유' });
});

test('한 줄에 여러 가지를 적고 그중 하나만 지워도 나머지는 남는다', () => {
    assert.equal(joinMemo('우유, 두부', '우유', '우유, 두부\n배추'), '배추\n우유');
    assert.equal(joinMemo('', '우유', '우유, 두부', ['우유, 두부', '우유, 두부, 배추']), '우유');
});

test('답을 못 받은 채 여러 번 보낸 글을 모두 기억한다', () => {
    const once = addSent({ memo: '우유\n두부', before: '우유' });
    assert.deepEqual(once, { memo: '우유\n두부', before: '우유', sent: ['우유\n두부'] });
    assert.deepEqual(addSent({ ...once, memo: '우유\n배추' }), { memo: '우유\n배추', before: '우유', sent: ['우유\n두부', '우유\n배추'] });
});

test('응답이 끊긴 뒤 원래대로 되돌린 줄은 사라지지 않고, 그사이 다른 기기에서 지운 줄은 되살아나지 않는다', () => {
    assert.equal(joinMemo('우유', '우유', '우유, 두부', ['우유, 두부', '우유']), '우유');
    assert.equal(joinMemo('우유\n배추', '우유\n배추\n콩', '우유\n콩', ['우유\n배추\n콩']), '우유\n콩');
    assert.deepEqual(addSent({ memo: '우유', before: '', sent: ['우유'] }).sent, ['우유'], '같은 글을 다시 보내도 한 번만 적는다');
});
