package push

// SendLate is what happens after a message has waited: the rest of Send.
var SendLate = (*Sender).send
