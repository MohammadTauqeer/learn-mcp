# Step 04 Project Defence Script (`learn-mcp-step-04`)

**Author:** Mohammad Tauqeer  
**Live MCP URL:** `https://learn-mcp-step-04.mohammad-tauqeer.workers.dev/mcp`  
**Git Tag:** `step-04-done`  
**Target Duration:** 4–5 Minutes

---

## 1. Intro & "It Works" (0:00 – 1:00)
* **Screen par dikhayein:** Browser mein `https://learn-mcp-step-04.mohammad-tauqeer.workers.dev/mcp` aur `https://learn-mcp-step-04.mohammad-tauqeer.workers.dev/.well-known/oauth-protected-resource` tabs.
* **Script:**
  > "Assalam-o-Alaikum, mera naam Mohammad Tauqeer hai. Ye mera Build and Sell MCP Apps bootcamp ka Step 04 hai — `learn-mcp-step-04`. Ismein maine apne notes MCP server ko Better Auth aur Cloudflare D1 ke sath OAuth 2.1 ke peeche protect kiya hai. Agar koi bina token ke `/mcp` hit karta hai to server `401` (`missing authorization header`) return karta hai, aur `/.well-known/oauth-protected-resource` discovery metadata batata hai ke client ko kahan se sign in karna hai."

---

## 2. One Tool End-to-End (1:00 – 2:15)
* **Screen par dikhayein:** Claude ya ChatGPT ka tab jismein `list_company_members` ka result open ho.
* **Script:**
  > "Maine is server ko Claude aur ChatGPT dono se connect karke OAuth sign-in verify kiya hai. Pehli sign-in par Better Auth ka `organization` plugin automatically ek personal company banata hai aur user ko `admin` role deta hai. Yahan `list_company_members` tool chal raha hai: token verify hone ke baad server `src/auth.ts` mein `userId`, `orgId`, aur D1 ki `member` table se current role check karta hai. Chunkay mera role `admin` hai, mujhe apni company ke members nazar aa rahe hain. Agar koi regular `member` is tool ko call kare, to server handler ke andar hi clear `403 Forbidden` error return karta hai."

---

## 3. One Tenant-Isolation Decision (2:15 – 3:30)
* **Screen par dikhayein:** VS Code mein `step-04-auth/src/index.ts` (KV key prefixing wala hissa).
* **Script:**
  > "Multi-tenant security ke liye maine do decisions liye hain. Pehla, `orgId` aur `userId` kabhi bhi tool argument se nahi liye jaate — wo hamesha verified JWT token se aate hain. Dusra, Workers KV mein har note ki key ko `org:<orgId>:user:<userId>:note:<noteId>` format se prefix kiya hai aur listing sirf usi prefix par hoti hai. Isse ek company ka user ya usi company ka koi dusra user kisi aur ke notes na list kar sakta hai aur na read kar sakta hai."

---

## 4. One Change I Made / Problem Solved (3:30 – 4:30)
* **Screen par dikhayein:** Terminal ya `step-04-auth/NOTES.md`.
* **Script:**
  > "Ek practical issue jo deployment ke waqt aaya: naye Worker par `cf workers secrets update` fail ho raha tha kyunke Worker abhi exist nahi karta tha. Maine `--secrets-file .dev.vars` se pehli deploy ki, aur uske baad jab discovery metadata mein `localhost:8787` show hua to `BETTER_AUTH_URL` secret ko live Workers URL par update karke OAuth flow fix kiya. Saare 9 automated tests `workerd` mein pass hain, aur `claude.png`, `chatgpt.png`, aur `NOTES.md` tag `step-04-done` ke sath GitHub par push ho chuke hain. Shukriya!"

---

## Quick Verification Summary
- **Auth Database:** Cloudflare D1 (`learn-mcp-step-04-auth`)
- **Notes Storage:** Workers KV (`learn-mcp-step-04-notes`) with `org:<orgId>:user:<userId>:note:<noteId>` prefixing
- **Clients Verified:** Claude (`claude.png`) and ChatGPT (`chatgpt.png`)
- **Tests:** 9/9 passed in `workerd`