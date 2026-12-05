import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const browser = await chromium.launch({args:['--enable-unsafe-swiftshader']})
try {
    for (const file of (process.argv[3] ?? "4,2,0").split(",").map(Number)) {
        const page = await browser.newPage({viewport:{width:1000,height:900}})
        await page.goto(process.argv[2] ?? 'http://localhost:8081', {waitUntil:'domcontentloaded'})
        await page.getByText(/红方候选着法.*44/).first().waitFor()
        const box = await page.locator('canvas').first().boundingBox()
        const cell = box.width / 9.44
        for (const row of [6,5]) await page.mouse.click(box.x+(file+0.72)*cell,box.y+(row+0.72)*cell)
        await page.getByRole('button',{name:'对局设置'}).click()
        await page.getByRole('radio',{name:'红方 AI 电脑'}).click()
        await page.getByRole('button',{name:'确定'}).click()
        let rows = []
        for (let attempt = 0; rows.length < 10 && attempt < 4; attempt++) {
            // Read committed samples from the settings panel. Opening-book decisions
            // can update the last-move label without contributing a search sample.
            await page.waitForTimeout((10 - rows.length) * 4700)
            await page.getByRole('button',{name:'对局设置'}).click()
            const expand = page.getByRole('button',{name:'查看采样数据'})
            if (await expand.count()) await expand.click()
            const data = page.getByText(/^\[\{"ply":/).first()
            if (await data.count()) rows = JSON.parse(await data.innerText()).slice(0,10)
            if (rows.length < 10) await page.getByRole('button',{name:'取消'}).click()
        }
        assert.equal(rows.length,10)
        console.log(JSON.stringify({file,rows}))
        await page.close()
    }
} finally { await browser.close() }