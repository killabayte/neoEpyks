# Calls while the page is closed

How a call reaches somebody who does not have neoEpyks open, and how to find out whether it does so reliably enough. The measurement belongs to [issue 14](https://github.com/killabayte/neoEpyks/issues/14).

## How it works

1. When a call begins to ring for a person, `neod` sends one encrypted message to every browser in which they turned on call alerts. It says that a call rings, and not whose.
2. The browser starts [`sw.js`](../web/public/sw.js), also without a page. That asks `neod` whether the call still rings for this person and who calls, and shows one notification.
3. When it stops ringing for the person, a second message replaces the notification with a quiet one: missed, answered on another device, or declined. The device that answered or declined gets none.
4. A press on the notification brings a page to the front and tells it which call the person wants to answer. The page asks `neod` once more. It answers only that call, only while it rings, and only if the browser opens the microphone without a question. Otherwise it shows the ringing call with its green button.

A phone that loses its network after the first message keeps the notification until it is online again. The web has no way to give a notification an end. A press on an old one only opens the page.

There is one notification with the sound of the system. It does not go on ringing like a phone call. Whether that is loud enough is one of the things to find out.

## How to measure it

You need the [installation on a server](../README.md#put-it-on-a-server), a caller at a computer, and the phone in question with call alerts turned on and the microphone allowed.

**20 calls to the locked phone, for every type of phone in use.** Ten in Wi-Fi and ten in mobile data. Before each one, close the page, lock the phone and leave it alone for some minutes. A few times leave it for more than an hour, because phones save more power then. Write down for each call:

| | |
| --- | --- |
| The notification came | within 10 seconds, later, or not |
| It said | who calls, or only "Open neoEpyks to check your calls" |
| Somebody in the next room heard it | yes or no |
| From the press until both hear each other | seconds, and how many presses |

At least 19 of 20 notifications should come within 10 seconds. That is a small sample, so it shows a bad phone and does not prove a good one.

**Apart from these, a few calls each:**

- The caller gives up, another device answers, or the same person calls again at once. Is an old ringing notification left, and for how long? Does a press on it do nothing?
- The phone has no network when the caller gives up, and gets it back later.
- Windows with the page closed, without any browser window, and with the browser fully ended, in Chrome and in Edge.
- Do Not Disturb, a browser that was stopped in the settings of the phone, and notifications that are not allowed. Do not count these among the 20.
