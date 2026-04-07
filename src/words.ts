export const WORDS: string[] = [
  // Animals
  "cat", "dog", "elephant", "giraffe", "penguin", "dolphin", "butterfly", "octopus",
  "kangaroo", "flamingo", "turtle", "parrot", "whale", "spider", "shark", "lion",
  "tiger", "bear", "monkey", "eagle", "snake", "rabbit", "panda", "wolf", "fox",
  "owl", "frog", "horse", "chicken", "duck", "bat", "bee", "ant", "snail", "crab",

  // Food & Drink
  "pizza", "hamburger", "sushi", "taco", "pancake", "donut", "ice cream", "popcorn",
  "watermelon", "banana", "cookie", "cupcake", "french fries", "hot dog", "sandwich",
  "chocolate", "cheese", "spaghetti", "pie", "bread", "coffee", "juice", "cake",
  "apple", "grape", "lemon", "strawberry", "pineapple", "avocado", "broccoli",

  // Objects
  "umbrella", "telescope", "headphones", "scissors", "keyboard", "guitar", "bicycle",
  "camera", "flashlight", "microphone", "backpack", "candle", "clock", "compass",
  "diamond", "envelope", "feather", "glasses", "hammer", "key", "ladder", "magnet",
  "notebook", "paintbrush", "pillow", "rocket", "sword", "trophy", "violin", "wheel",
  "balloon", "drum", "lamp", "mirror", "pencil", "phone", "ring", "shoe", "watch",

  // Places & Nature
  "beach", "castle", "volcano", "waterfall", "rainbow", "island", "desert", "mountain",
  "forest", "cave", "lighthouse", "bridge", "pyramid", "igloo", "hospital", "library",
  "museum", "airport", "stadium", "church", "moon", "sun", "star", "cloud", "tree",

  // Activities & Actions
  "swimming", "dancing", "fishing", "camping", "skiing", "surfing", "painting",
  "cooking", "singing", "juggling", "skateboarding", "bowling", "boxing", "climbing",
  "diving", "gardening", "hiking", "karate", "running", "sleeping", "yawning",

  // Transportation
  "airplane", "helicopter", "submarine", "sailboat", "train", "motorcycle", "spaceship",
  "ambulance", "firetruck", "tank", "taxi", "bus", "canoe",

  // Misc
  "robot", "pirate", "ninja", "wizard", "ghost", "alien", "mermaid", "vampire",
  "zombie", "angel", "dragon", "unicorn", "snowman", "scarecrow", "astronaut",
  "crown", "treasure", "tornado", "lightning", "earthquake", "sunrise", "sunset",
  "fireworks", "bonfire", "snowflake", "icicle", "cactus", "mushroom", "rose",
  "sunflower", "leaf", "acorn", "nest", "web", "bone", "skull", "heart", "brain",
  "eye", "hand", "foot", "mouth", "ear", "nose"
];

export function getRandomWords(count: number): string[] {
  const shuffled = [...WORDS].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}
