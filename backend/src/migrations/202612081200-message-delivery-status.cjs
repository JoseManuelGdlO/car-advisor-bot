"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const deliveryStatus = Sequelize.ENUM("pending", "sent", "delivered", "read", "failed");
    await queryInterface.addColumn("messages", "provider_message_id", {
      type: Sequelize.STRING(128),
      allowNull: true,
    });
    await queryInterface.addColumn("messages", "delivery_status", {
      type: deliveryStatus,
      allowNull: true,
    });
    await queryInterface.addColumn("messages", "delivery_error_code", {
      type: Sequelize.INTEGER,
      allowNull: true,
    });
    await queryInterface.addIndex("messages", ["provider_message_id"], {
      unique: true,
      name: "uniq_messages_provider_message_id",
    });
    await queryInterface.addColumn("conversations", "last_delivery_status", {
      type: Sequelize.STRING(16),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("conversations", "last_delivery_status");
    await queryInterface.removeIndex("messages", "uniq_messages_provider_message_id");
    await queryInterface.removeColumn("messages", "delivery_error_code");
    await queryInterface.removeColumn("messages", "delivery_status");
    await queryInterface.removeColumn("messages", "provider_message_id");
  },
};
