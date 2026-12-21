// @vitest-environment node
import {expect, it} from "vitest";
import {handleInboundText} from "../engine";
import {SIM_COMPANY, SLOT, World, simLead} from "./world";

it("runs the documented sandbox walk-through", async () => {
  const world = new World();
  const ports = world.ports();
  await handleInboundText({providerSid: "SM-1", text: "yes"}, SIM_COMPANY, simLead(1), ports);
  await handleInboundText({providerSid: "SM-2", text: "tuesday at 2"}, SIM_COMPANY, simLead(1), ports);
  await handleInboundText({providerSid: "SM-3", text: "yes"}, SIM_COMPANY, simLead(1), ports);
  expect(world.sent.map((message) => message.body)).toEqual([
    "Thanks Dana. I have these times for a free virtual consult with Northfield Roofing: 1) Tue, Dec 8, 10:00 AM  2) Wed, Dec 9, 9:00 AM  3) Thu, Dec 10, 11:00 AM. Which works best?",
    "Tue, Dec 8, 2:00 PM is open. Want me to book it?",
    "You're booked for Tue, Dec 8, 2:00 PM with Northfield Roofing. Reply here if anything changes.",
  ]);
  expect([...world.bookings.values()].map((booking) => booking.startsAt)).toEqual([SLOT.tue14]);
  expect(world.handoffs).toEqual([]);
});
